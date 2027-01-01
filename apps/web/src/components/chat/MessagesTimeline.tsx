import type { ProviderMentionSkill } from "@t3tools/client-runtime/providerSkills";
import type { TimelineResponseFollow } from "./responseFollow";
import { deriveTimelineSendMotion } from "./timelineEntranceMotion";
import { useWorkingRowExit } from "./workingRowExit";
import { useBoundedAnswerFollow } from "./useBoundedAnswerFollow";
import {
  startFollowResume,
  timelineRowsKey,
  type ReadingHistoryPage,
  type RestingAtReadingEnd,
  useInteractionSettling,
  useReadingBookkeepingFrame,
  useReadingRestoreTarget,
  useSaveReadingPosition,
  watchReaderLeavingEnd,
} from "./readerScrolling";
import { countUnreadBelow, unreadMessagesForThread } from "./unreadTimelineMessages";
import {
  answerActionsBelow,
  latestTurnUnfinished,
  readerAtReadingEnd,
  readingEndAllowance,
  readingEndGapOnScreen,
} from "./readerScrollPolicy";
import {
  emptyAgentPanelModel,
  type AgentPanelModel,
} from "@t3tools/client-runtime/state/subagentRuntime";
import { observeLiveActivitySweep } from "./liveActivity";
import { type ChatMessage } from "../../types";
import { deriveTerminalAssistantMessageIds } from "./MessagesTimeline.logic";
import { settledListThreadKey } from "../scient-fork/forkLanding";
import type { OrchestrationV2ContextTransfer } from "@t3tools/contracts/orchestrationV2";
import { ScanTextIcon } from "lucide-react";
import { SideChatCitationContext, type CitationDestination } from "~/scient/chat/sideChatCitation";
import { ForkMarkerSeparator } from "~/scient/fork/ForkMarkerSeparator";
import { TRACE_ICON_STROKE } from "~/scient/presentation/traceIcons";
import { subagentWorkflowIdsFor } from "~/scient/presentation/subagentRowGroups";
import { readAloudController } from "../../speech/readAloud";
import { setReadAloudRevealer } from "../../speech/readAloudHighlight";
import { readAloudSourceAt } from "../../speech/readAloudHighlight";
import { toastReadAloudError } from "./ReadAloudButton";
import { T, useGT, useMessages, Var } from "gt-react";
import type { SideThreadOpenIntent } from "@t3tools/client-runtime/side-thread";
import type { ThreadRunSummary } from "@t3tools/client-runtime/state/models";
import {
  historyGapSeamsByRow,
  INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE,
  threadErrorText,
  transitionThreadHistoryAutoLoad,
  type ThreadHistoryAutoLoadBoundary,
  type ThreadHistoryAutoLoadGap,
  type ThreadHistoryAutoLoadState,
  type ThreadHistoryAutoLoadViewport,
  type ThreadHistoryGapSeam,
} from "@t3tools/client-runtime/state/threads";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import type { ToolCallDiffTarget } from "../../diffPanelStore";
import { AudioPreviewUnmountContext } from "../files/AudioPreview";
import { ThreadFindTimelineContext } from "./ThreadFindProvider";
import { MarkdownFindContext } from "./markdownFindContext";
import { ChatCanvasTimelineContext } from "./ChatCanvasContext";
import { WorkLogBlock, WorkLogRow } from "./WorkLog";
import { TimelinePendingApprovalRow } from "./TimelinePendingApprovalRow";
import type { WorktreeSetupSnapshot } from "@t3tools/contracts/worktreeSetup";
import { deriveTimelineMinimapItems } from "./timelineMinimapItems";
import type { AssistantCitation } from "@t3tools/contracts/assistantCitations";
import {
  type EnvironmentId,
  type MessageId,
  type RunAttemptId,
  type RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2Run,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import type { WorkflowOpening } from "@t3tools/client-runtime/state/subagentRuntime";
import { observeResize } from "~/lib/observeResize";
import { preserveReadingPosition } from "~/lib/preserveReadingPosition";
import { useStableCallback } from "~/hooks/useStableCallback";
import {
  expandRunFold,
  INITIAL_RUN_FOLDS,
  runFoldsAfterLatestRunChange,
  toggleRunFold,
} from "@t3tools/client-runtime/work-log/run-folds";
import { useOwnerWindow } from "~/lib/ownerWindow";

const NOOP_USE_ARTIFACT_TEMPLATE = () => {};
const EMPTY_PENDING_APPROVALS: ReadonlyArray<PendingApproval> = [];
const EMPTY_RESPONDING_REQUEST_IDS: TimelineRowSharedState["respondingRequestIds"] = [];

const NOOP_OPEN_ATTACHMENT = (_attachment: ChatFileAttachment) => {};

import { resolveChatListAnchoredEndSpace } from "@t3tools/shared/chatList";

import {
  memo,
  use,
  useContext,
  useLayoutEffect,
  useEffect,
  useEffectEvent,
  useId,
  useImperativeHandle,
  useRef,
  useState,
  type ComponentRef,
  type ReactNode,
  type Ref,
  type SyntheticEvent,
} from "react";
import { LegendList, type LegendListRef } from "@legendapp/list/react";
import { type PendingApproval, type TimelineEntry } from "../../session-logic";
import type { CodexArtifactTemplate } from "@t3tools/shared/codexArtifactTemplates";
import { type ChatFileAttachment, type TurnDiffSummary } from "../../types";
import {
  ArrowRightIcon,
  BotIcon,
  CircleAlertIcon,
  MessageSquareIcon,
  MessagesSquareIcon,
  ChevronDownIcon,
  ChevronRightIcon,
} from "lucide-react";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { Skeleton } from "../ui/skeleton";
import { ExpandedImagePreview } from "./ExpandedImagePreview";
import {
  CHAT_TIMELINE_ANCHOR_OFFSET,
  readTimelinePosition,
  type RememberedTimelinePosition,
} from "./timelineScrollAnchoring";
import { AssistantSelectionToolbar } from "./AssistantSelectionToolbar";
import type { AssistantCitationSourceAnchor } from "~/lib/assistantTextSelection";
import type { ShortcutMatchContext } from "~/keybindings";
import { type AssistantCitationRequest } from "./AssistantCitationSource";
import { useAssistantCitationTarget } from "./useAssistantCitationTarget";
import { worktreeSetupAgentStarted } from "@t3tools/client-runtime/worktree-setup";
import { resolveCitationPhase, type CitedHistory } from "./citationProcedure";
import {
  timelineEndBandCoversScrollRange,
  resolveTimelineMinimapHasPersistentGutter,
  resolveTimelineMinimapCurrentIndex,
  isTimelineMinimapTurnVisible,
  resolveTimelineMinimapVisibleRange,
  resolveTimelineMinimapHitStrip,
  TIMELINE_MINIMAP_TARGET_OFFSET,
  timelineTurnFoldRunIdsByEntryId,
  timelineRowHistoryEndOrdinal,
  timelineRowSpanIndices,
  liveAnswerPreview,
  type MessagesTimelineRow,
  type MessagesTimelineRowsInput,
  type TimelineLatestRun,
  timelineEntryRunId,
} from "./MessagesTimeline.logic";
import { type ThreadFindMatch } from "./threadFind";
import { useThreadFindNavigation } from "./useThreadFindNavigation";
import { TooltipProvider, TooltipScrollDismissArea } from "../ui/tooltip";
import { WorktreeSetupCard } from "./WorktreeSetupCard";
import { useOpenPrLink } from "~/lib/openPullRequestLink";
import { cn } from "~/lib/utils";
import { type TimestampFormat } from "@t3tools/contracts/settings";
import { TimelineSystemDivider } from "./TimelineSystemDivider";

// SCIENT-FORK:START — a wheel over the opening cover still moves the timeline.
import { passCoverWheelToTimeline } from "~/scient/chat/timelineOpeningCoverWheel";
// SCIENT-FORK:END
import { TimelineMinimap } from "./TimelineMinimap";
import {
  type TimelineRowSharedState,
  type TimelineRowActivityState,
  SelectedTimelineRowIdsCtx,
  TimelineRowCtx,
  TimelineRowActivityCtx,
  type WorkGroupViewState,
  type TimelineRow,
} from "./timelineRowContext";
import { threadLinkOrigins } from "./MarkdownThreadLink";
import { McpServerIconsProvider } from "./McpServerIconsContext";
import { TimelineRowTimestamp, ActivityShimmerOverlay } from "./TimelineRowParts";
import {
  WorkGroupSection,
  WorkingTimelineRow,
  WorkDisclosure,
  FadingThinkingTimelineRow,
  LiveWorkEntryTimelineRow,
  WorkGroupToggleTimelineRow,
} from "./TimelineWorkGroupRows";
import { ViewedImagesTimelineRow } from "./TimelineWorkEntryRow";
import { UserMessageRow } from "./TimelineUserMessageRow";
import {
  AssistantTimelineRow,
  AssistantMetaTimelineRow,
  ProposedPlanTimelineRow,
  HtmlRenderTimelineRow,
  SentMessageTimelineRow,
  HomeWidgetTimelineRow,
  McpAppTimelineRow,
} from "./TimelineAssistantRows";
import { V2EventTimelineRow } from "./TimelineV2EventRow";
import {
  lastUserMessageRowIndex,
  holdTimelineRowTarget,
  startTimelinePositionRestore,
  type TimelineRowTarget,
} from "./useTimelinePositionRestore";
import { attachTimelineViewport, type TimelineViewport } from "./timelineViewport";
import { useThreadFindPositionReader } from "./useThreadFindPositionReader";
import { ThreadActivityAnnouncer } from "./ThreadActivityAnnouncer";
import { useStableHandoffRuns, useIncrementalTimelineRows, useStableRows } from "./useTimelineRows";
import { useClientSettings } from "../../hooks/useSettings";
import { useAtomValue } from "@effect/atom-react";
import { serverEnvironment } from "../../state/server";

function timelineListStateFor(identity: string): {
  readonly identity: string;
  readonly rememberedPosition: RememberedTimelinePosition | undefined;
  readonly workGroupViewState: WorkGroupViewState;
} {
  const rememberedPosition = readTimelinePosition(identity);
  return {
    identity,
    rememberedPosition,
    workGroupViewState: rememberedPosition?.disclosures?.workGroupState ?? {
      scrollPositions: new Map(),
      expandedEntries: new Set(),
    },
  };
}

// SCIENT-FORK: the longest an opening stays covered waiting for its restore
// (about the restore's own settle budget, useTimelinePositionRestore.ts).
const OPENING_REVEAL_FALLBACK_MS = 1000;
const TIMELINE_LIST_HEADER = <div className="h-3 sm:h-4" />;
const TIMELINE_LIST_FADE_HEADER = (
  <div className="h-[var(--workspace-titlebar-scroll-fade-height)]" />
);
function TimelineListFooter({
  composerInset,
  onGrow,
  status,
  children,
}: {
  readonly composerInset: number;
  readonly onGrow: (() => void) | undefined;
  readonly status: ReactNode;
  readonly children?: ReactNode;
}) {
  const contentRef = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports growth of the footer's content, which the list does not follow
  useLayoutEffect(() => {
    const content = contentRef.current;
    if (!content || !onGrow) return;
    let height = content.offsetHeight;
    return observeResize(content, () => {
      const next = content.offsetHeight;
      if (next > height) onGrow();
      height = next;
    });
  }, [onGrow]);
  return (
    <div>
      <div ref={contentRef}>{children}</div>
      <div className="relative min-h-4 overflow-clip">
        {status === null ? null : (
          <div className="pointer-events-none absolute inset-x-0 top-0">{status}</div>
        )}
        <div aria-hidden style={{ height: composerInset }} />
        <div aria-hidden className="h-3 sm:h-4" />
      </div>
    </div>
  );
}

const EMPTY_TIMELINE_SKILLS: ReadonlyArray<ProviderMentionSkill> = [];

const EMPTY_RUN_IDS: ReadonlySet<RunId> = new Set();
const EMPTY_TIMELINE_ENTRIES: ReadonlyArray<TimelineEntry> = [];

const CITED_HISTORY_LOADING: CitedHistory = { _tag: "loading" };

export interface MessagesTimelineHistoryControls {
  readonly hasMoreHistory: boolean;
  readonly loading: boolean;
  readonly error: string | null;
  readonly onLoadEarlier: (throughEntryId?: string, runId?: RunId | null) => void;
  readonly gaps?: ReadonlyArray<ThreadHistoryGapSeam>;
  readonly onLoadGap?: (seamItemId: string) => Promise<unknown>;
}

interface MessagesTimelineProps {
  pendingApprovals?: ReadonlyArray<PendingApproval>;
  heldApprovalRequestIds?: ReadonlySet<string> | undefined;
  respondingRequestIds?: TimelineRowSharedState["respondingRequestIds"];
  canOperateThread?: boolean;
  onRespondToApproval?: TimelineRowSharedState["onRespondToApproval"];
  citationRequest?: AssistantCitationRequest | null;
  citationHistory?: CitedHistory;
  onCiteAssistantText?: (
    citation: AssistantCitation,
    sourceAnchor: AssistantCitationSourceAnchor | undefined,
    destination: CitationDestination,
  ) => boolean;
  getShortcutContext?: (target?: EventTarget | null) => ShortcutMatchContext;
  // SCIENT-FORK:START — agent-spawn rows read the agent panel model.
  agentPanelModel?: AgentPanelModel;
  onOpenSubagents?: (() => void) | undefined;
  // SCIENT-FORK:END
  onReplyToResponse?: TimelineRowSharedState["onReplyToResponse"];
  isWorking: boolean;
  /** The thread is catching up from a cached copy, whose working state may be stale. */
  syncing?: boolean;
  /** The last read failed, so activity the projection still shows may be over. */
  stale?: boolean;
  runlessWorkActive?: boolean;
  activeTurnStartedAt?: string | null;
  /** Replaces "Thinking" while the active run's provider has not started a turn. */
  providerStartingLabel?: string | null;
  providerStarting?: NonNullable<ThreadRunSummary["providerStarting"]> | null;
  worktreeSetup?: WorktreeSetupSnapshot | null;
  onCancelWorktreeSetup?: () => void;
  retryableWorkspacePreparationRunIds?: ReadonlySet<RunId>;
  onRetryWorkspacePreparation?: (runId: RunId) => void;
  onWorktreeSetupWorkLocally?: () => void;
  onOpenWorktreeSetupTerminal?: (terminalId: string) => void;
  isPreparingWorktree?: boolean;
  isCompacting?: boolean;
  awaitingUser?: "approval" | "input" | null;
  /** Which request is waiting, so a second one of the same kind is announced too. */
  awaitingRequestId?: string | null;
  footer?: ReactNode;
  /** A transient line in the timeline's existing end padding. */
  footerStatus?: ReactNode;

  listRef: React.RefObject<LegendListRef | null>;
  timelineEntries: ReadonlyArray<TimelineEntry>;
  // SCIENT-FORK:START — hides the fork-initialization handoff event.
  contextTransfers?: ReadonlyArray<OrchestrationV2ContextTransfer> | undefined;
  // SCIENT-FORK:END
  latestRun: TimelineLatestRun | null;
  /** The run the screen reader announcer follows; see announcedRun. */
  announcedRun?: { readonly runId: RunId; readonly status: TimelineLatestRun["status"] } | null;
  /** See isDetailBehindShell. */
  detailBehindShell?: boolean;
  runningRunId?: RunId | null;
  turnDiffSummaries: ReadonlyArray<TurnDiffSummary>;
  routeThreadKey: string;
  displayThreadKey?: string;
  /** Off where another region already speaks the thread's status, like a subagent's bar. */
  announceTurnStatus?: boolean;
  onOpenToolDiff?: (target: ToolCallDiffTarget) => void;
  subagentRequests?: TimelineRowSharedState["subagentRequests"];
  workflowAgents?: MessagesTimelineRowsInput["workflowAgents"];
  onOpenThread: (
    threadId: OrchestrationV2TurnItem["threadId"],
    environmentId?: EnvironmentId,
    /** How the click asked to open a subagent or side chat; a plain click when absent. */
    intent?: SideThreadOpenIntent,
  ) => void;
  renderHtmlRender?: TimelineRowSharedState["renderHtmlRender"];
  turnItemSource?: TimelineRowSharedState["turnItemSource"];
  /**
   * The thread this one is a subagent or side chat of; `open` is absent when it cannot be
   * opened from here.
   */
  parentThreadLink?: {
    readonly title: string;
    /** A side chat's inherited rows collapse into this link. */
    readonly sideChat?: boolean;
    /** Where it runs, when that is another environment. */
    readonly environmentLabel?: string;
    /** What this thread is to it, when not its subagent or side chat: `Step of`, say. */
    readonly relation?: { readonly label: string; readonly actionLabel: string };
    readonly open?: () => void;
  } | null;
  workflowOpening?: WorkflowOpening | null;
  onForkFromRun?: (input: {
    readonly sourceThreadId: ThreadId;
    readonly runId: RunId;
  }) => Promise<void>;
  supportsConversationRollback: boolean;
  threadStartCheckpointAvailable?: boolean;
  availableRevertTurnCounts?: ReadonlyMap<RunId | null, number> | undefined;
  onRevertToTurnCount: (targetTurnCount: number, messageId: MessageId) => void;
  // SCIENT-FORK:START — Scient fork V2: separators and fork buttons.
  hasForkBaseline?: boolean;
  forkBaselineAssistantMessageId?: MessageId | null;
  forkOriginThreadId?: ThreadId | undefined;
  onForkAssistantMessage?: (messageId: MessageId) => void;
  onForkUserMessage?: (message: ChatMessage) => void;
  // SCIENT-FORK:END
  onUseArtifactTemplate?: (template: CodexArtifactTemplate) => void;
  onSendAppMessage?: (text: string) => Promise<void>;
  onRunShellCommand?: (command: string) => void;
  isRevertingCheckpoint: boolean;
  onImageExpand: (preview: ExpandedImagePreview) => void;
  onFileOpen?: (attachment: ChatFileAttachment) => void;
  onFileDownload?: (attachment: ChatFileAttachment) => void;
  activeThreadEnvironmentId: EnvironmentId;
  markdownCwd: string | undefined;
  resolvedTheme: "light" | "dark";
  timestampFormat: TimestampFormat;
  workspaceRoot: string | undefined;
  skills?: ReadonlyArray<ProviderMentionSkill>;
  runs: ReadonlyArray<OrchestrationV2Run>;
  anchorMessageId: MessageId | null;
  onAnchorReady: (messageId: MessageId, anchorIndex: number) => void;
  onAnchorSizeChanged: (messageId: MessageId, size: number) => void;
  contentInsetEndAdjustment: number;
  // SCIENT-FORK:START — placement in flight, the send follow and releasing unused reserved room.
  timelinePositioningPending?: boolean;
  readingFollowPromptId?: string | null;
  /** The send follow's lifecycle, owned by ChatView (chat/responseFollow.ts). */
  responseFollow?: TimelineResponseFollow;
  onReleaseUnusedAnchor?: () => void;
  // SCIENT-FORK:END
  onIsAtEndChange: (isAtEnd: boolean) => void;
  // SCIENT-FORK:START — the unread count below; no live-follow flag: the reading follow moves
  // the view (chat/useBoundedAnswerFollow.ts), never the list's end pinning.
  onActionsBelowChange?: (update: (shown: boolean) => boolean) => void;
  onUnreadBelowChange?: (count: number) => void;
  // SCIENT-FORK:END
  /** Receives the list's viewport when it mounts; the returned cleanup runs when it goes away. */
  onViewportAttach?: (viewport: TimelineViewport) => () => void;
  /** The footer's content grew, such as a new queued turn or status line. */
  onFooterGrow?: () => void;
  findOpen?: boolean;
  // SCIENT-FORK:START — a landing fork shows once its list is in place (scient/fork/chatViewFork.tsx).
  /** The thread whose rows the loaded list has positioned and held still, else null. */
  onPositionedThreadKeyChange?: ((threadKey: string | null) => void) | undefined;
  // SCIENT-FORK:END
  hideEmptyPlaceholder?: boolean;
  // SCIENT-FORK:START — the restore waits while older history loads.
  positionHistoryLoading?: boolean;
  // SCIENT-FORK:END
  /** Composer space to center the empty state against; held steady through collapse. */
  emptyPlaceholderInset: number;
  topFadeEnabled?: boolean;
  historyControls?: MessagesTimelineHistoryControls | undefined;
  // SCIENT-FORK:START — older pages for the reading-position restore (chat/readerScrolling.ts).
  loadEarlier?: ReadingHistoryPage | null;
  // SCIENT-FORK:END
  findExpanded?: boolean;
  findQuery?: string;
  activeFindMatch?: ThreadFindMatch | null;
  findNavigationId?: number;
  turnNavigationRef?: Ref<TimelineTurnNavigation>;
}

export interface TimelineTurnNavigation {
  /** Jumps like the minimap arrows; false when there is no turn that way. */
  step(direction: "previous" | "next"): boolean;
}

export function MessagesTimeline({
  awaitingSync = false,
  ...props
}: MessagesTimelineProps & {
  /** The entries are a kept copy shown as live, which its sync has not confirmed yet. */
  readonly awaitingSync?: boolean;
}) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Speech follows the displayed thread rather than the lifetime of virtualized message rows.
  useEffect(
    () => () => {
      readAloudController.stopMatching((id) => id.startsWith(`${props.routeThreadKey}:`));
    },
    [props.routeThreadKey],
  );
  const find = useContext(ThreadFindTimelineContext);
  // Opening find announces its navigation through threadFindStore; a thread
  // shown with find already open restores before find reveals its match.
  return (
    <McpServerIconsProvider environmentId={props.activeThreadEnvironmentId}>
      {/* SCIENT-FORK:START — Scient's reading sizes, for the rows and the empty view. */}
      <div className="scient-reading-ui h-full min-h-0">
        <ConversationTimeline
          {...props}
          {...find}
          syncing={props.syncing === true || awaitingSync}
        />
      </div>
      {/* SCIENT-FORK:END */}
    </McpServerIconsProvider>
  );
}

const ConversationTimeline = memo(function ConversationTimeline({
  pendingApprovals = EMPTY_PENDING_APPROVALS,
  heldApprovalRequestIds,
  respondingRequestIds = EMPTY_RESPONDING_REQUEST_IDS,
  canOperateThread = false,
  onRespondToApproval,
  citationRequest = null,
  citationHistory = CITED_HISTORY_LOADING,
  onCiteAssistantText,
  getShortcutContext,
  // SCIENT-FORK:START
  agentPanelModel,
  onOpenSubagents,
  // SCIENT-FORK:END
  onReplyToResponse,
  isWorking,
  syncing = false,
  stale = false,
  runlessWorkActive = false,
  activeTurnStartedAt = null,
  providerStartingLabel = null,
  providerStarting = null,
  worktreeSetup = null,
  footer = null,
  footerStatus = null,
  onCancelWorktreeSetup,
  retryableWorkspacePreparationRunIds = EMPTY_RUN_IDS,
  onRetryWorkspacePreparation,
  onWorktreeSetupWorkLocally,
  onOpenWorktreeSetupTerminal,
  isPreparingWorktree = false,
  isCompacting = false,
  awaitingUser = null,
  awaitingRequestId = null,
  listRef,
  timelineEntries,
  // SCIENT-FORK:START
  contextTransfers,
  // SCIENT-FORK:END
  findOpen = false,
  findExpanded = false,
  findQuery = "",
  activeFindMatch = null,
  findNavigationId = 0,
  turnNavigationRef,
  latestRun,
  announcedRun = null,
  detailBehindShell = false,
  runningRunId = null,
  turnDiffSummaries,
  routeThreadKey,
  displayThreadKey,
  announceTurnStatus = true,
  onOpenToolDiff,
  onOpenThread,
  subagentRequests,
  workflowAgents,
  renderHtmlRender,
  turnItemSource,
  parentThreadLink = null,
  workflowOpening = null,
  onForkFromRun,
  supportsConversationRollback,
  threadStartCheckpointAvailable = false,
  availableRevertTurnCounts,
  onRevertToTurnCount,
  // SCIENT-FORK:START
  hasForkBaseline,
  forkBaselineAssistantMessageId,
  forkOriginThreadId,
  onForkAssistantMessage,
  onForkUserMessage,
  // SCIENT-FORK:END
  onUseArtifactTemplate = NOOP_USE_ARTIFACT_TEMPLATE,
  onSendAppMessage,
  onRunShellCommand,
  isRevertingCheckpoint,
  onImageExpand,
  onFileOpen = NOOP_OPEN_ATTACHMENT,
  onFileDownload = NOOP_OPEN_ATTACHMENT,
  activeThreadEnvironmentId,
  markdownCwd,
  resolvedTheme,
  timestampFormat,
  workspaceRoot,
  skills = EMPTY_TIMELINE_SKILLS,
  runs: runsProp,
  anchorMessageId,
  onAnchorReady,
  onAnchorSizeChanged,
  contentInsetEndAdjustment: composerInsetEnd,
  // SCIENT-FORK:START — placement in flight, the send follow and releasing unused reserved room.
  timelinePositioningPending = false,
  readingFollowPromptId = null,
  responseFollow,
  onReleaseUnusedAnchor,
  // SCIENT-FORK:END
  onIsAtEndChange,
  // SCIENT-FORK:START — the unread count below.
  onActionsBelowChange,
  onUnreadBelowChange,
  // SCIENT-FORK:END
  onViewportAttach,
  // SCIENT-FORK:START
  onPositionedThreadKeyChange,
  // SCIENT-FORK:END
  onFooterGrow,
  hideEmptyPlaceholder = false,
  // SCIENT-FORK:START — the restore waits while older history loads.
  positionHistoryLoading = false,
  // SCIENT-FORK:END
  emptyPlaceholderInset,
  topFadeEnabled = false,
  historyControls,
  // SCIENT-FORK:START
  loadEarlier = null,
  // SCIENT-FORK:END
}: MessagesTimelineProps) {
  const m = useMessages();
  const windowsHost = useAtomValue(
    serverEnvironment.configValueAtom(activeThreadEnvironmentId),
    (config) => config?.environment.platform.os === "windows",
  );
  const windowsDrivePaths = useAtomValue(
    serverEnvironment.configValueAtom(activeThreadEnvironmentId),
    (config) => config?.environment.capabilities.windowsDrivePaths,
  );
  const gt = useGT();
  const canvas = use(ChatCanvasTimelineContext);
  const citeInSideChat = use(SideChatCitationContext); // SCIENT-FORK
  const previewEndInset = canvas?.previewEndInset;
  const contentInsetEndAdjustment =
    previewEndInset == null ? composerInsetEnd : Math.max(composerInsetEnd, previewEndInset);
  const listIdentityKey = displayThreadKey ?? routeThreadKey;
  // LegendList keys its WeakMap size cache by keyExtractor; a per-mount instance lets
  // unmounted timelines and their detached DOM be collected.
  const [keyExtractor] = useState(createTimelineKeyExtractor);
  const openAtLastUserMessage = useClientSettings(
    (settings) => settings.openThreadsAtLastUserMessage,
  );
  // Snapshot restore positions on identity changes; ongoing scroll writes must not move them.
  // Find open at the opening is part of the snapshot: opening find later
  // announces its own navigation (threadFindStore's announceOpening).
  const [listState, setListState] = useState(() => ({
    ...timelineListStateFor(listIdentityKey),
    findOpenAtOpening: findOpen,
    // SCIENT-FORK:START — the opening preference applies once per opening: changing it while
    // reading must not move the view (opensAtLastUserMessage).
    openAtLastUserMessageAtOpening: openAtLastUserMessage,
    // SCIENT-FORK:END
  }));
  const [runFolds, setRunFolds] = useState(
    () => listState.rememberedPosition?.disclosures?.runs ?? INITIAL_RUN_FOLDS,
  );
  const [expandedWorkGroupIds, setExpandedWorkGroupIds] = useState<ReadonlySet<string>>(
    () => listState.rememberedPosition?.disclosures?.workGroups ?? new Set(),
  );
  const [expandedAttemptIds, setExpandedAttemptIds] = useState<ReadonlySet<RunAttemptId>>(
    () => listState.rememberedPosition?.disclosures?.attempts ?? new Set(),
  );
  // SCIENT-FORK:START — spawn rows expand in place; upstream dropped this
  // disclosure, so it lives only for the mounted thread.
  const [expandedSpawnEntryIds, setExpandedSpawnEntryIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  // SCIENT-FORK:END
  // SCIENT-FORK:START — the reading end, the loaded list and older-history paging for the restore.
  // Whether the latest run is unfinished: its latest content is then the reading end.
  const turnUnfinished = latestTurnUnfinished(runningRunId, latestRun?.status);
  const [readingListLoaded, setReadingListLoaded] = useState(false);
  const requestedReadingPages = useRef({ key: listIdentityKey, cursors: new Set<string>() });
  // Runs before the restore target's paging effect, which reads these cursors.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- resets the per-thread paging cursor ref before the restore's paging effect reads it
  useLayoutEffect(() => {
    if (requestedReadingPages.current.key !== listIdentityKey) {
      requestedReadingPages.current = { key: listIdentityKey, cursors: new Set() };
    }
  }, [listIdentityKey]);
  // A saved message that no longer exists (a revert, a deleted turn) must not
  // page in the whole history: after a few pages, a neighbor or the end is used.
  const [readingHistoryPages, setReadingHistoryPages] = useState({
    key: listIdentityKey,
    count: 0,
  });
  // SCIENT-FORK:END
  // SCIENT-FORK:START — every opening takes the restore step below (the list never opens at its
  // end on its own; see initialScrollAtEnd), and with find open it releases follow once for find.
  const [positionedThreadKey, setPositionedThreadKey] = useState<string | null>(null);
  // SCIENT-FORK:END
  const restoringThreadPosition = positionedThreadKey !== listIdentityKey;
  // SCIENT-FORK:START — the thread whose positioning ran out of frames before it held
  // still (scient-fork/forkLanding.ts). No settling identity: nothing pins the end.
  const [abandonedPositionKey, setAbandonedPositionKey] = useState<string | null>(null);
  // The thread whose opening was shown before it reported positioned (OPENING_REVEAL_FALLBACK_MS).
  const [openingShownKey, setOpeningShownKey] = useState<string | null>(null);
  // SCIENT-FORK:END
  const ownerWindow = useOwnerWindow();
  const [playingAudioRows, setPlayingAudioRows] = useState<ReadonlyMap<HTMLAudioElement, string>>(
    () => new Map(),
  );
  const [fullscreenAppRowId, setFullscreenAppRowId] = useState<string | null>(null);
  let paintedRunFolds = runFolds;
  let paintedExpandedWorkGroupIds = expandedWorkGroupIds;
  let paintedExpandedAttemptIds = expandedAttemptIds;
  // SCIENT-FORK:START
  let paintedExpandedSpawnEntryIds = expandedSpawnEntryIds;
  // SCIENT-FORK:END
  const identityChanged = listState.identity !== listIdentityKey;
  const { rememberedPosition, workGroupViewState } = identityChanged
    ? timelineListStateFor(listIdentityKey)
    : listState;
  // SCIENT-FORK:START
  const openAtLastUserMessageAtOpening = identityChanged
    ? openAtLastUserMessage
    : listState.openAtLastUserMessageAtOpening;
  // SCIENT-FORK:END
  if (identityChanged) {
    setPlayingAudioRows(new Map());
    setListState({
      identity: listIdentityKey,
      rememberedPosition,
      workGroupViewState,
      findOpenAtOpening: findOpen,
      // SCIENT-FORK:START
      openAtLastUserMessageAtOpening,
      // SCIENT-FORK:END
    });
    setPositionedThreadKey(null);
    // SCIENT-FORK:START — a new thread's positioning starts over; no settling identity.
    setAbandonedPositionKey(null);
    setOpeningShownKey(null);
    // SCIENT-FORK:END
    setFullscreenAppRowId(null);
    paintedRunFolds = rememberedPosition?.disclosures?.runs ?? INITIAL_RUN_FOLDS;
    paintedExpandedWorkGroupIds = rememberedPosition?.disclosures?.workGroups ?? new Set();
    paintedExpandedAttemptIds = rememberedPosition?.disclosures?.attempts ?? new Set();
    // SCIENT-FORK:START
    paintedExpandedSpawnEntryIds = new Set();
    setExpandedSpawnEntryIds(paintedExpandedSpawnEntryIds);
    // SCIENT-FORK:END
    setRunFolds(paintedRunFolds);
    setExpandedWorkGroupIds(paintedExpandedWorkGroupIds);
    setExpandedAttemptIds(paintedExpandedAttemptIds);
  }
  const citationThreadRef = parseScopedThreadKey(routeThreadKey);
  const openPullRequest = useOpenPrLink(citationThreadRef ?? undefined);
  // SCIENT-FORK:START — agent-spawn rows expand in place (scient/presentation/AgentSpawnRow.tsx).
  const onToggleSpawnRow = (entryId: string, expanded: boolean, runId?: RunId) => {
    setExpandedSpawnEntryIds((current) => {
      if (current.has(entryId) === expanded) return current;
      const next = new Set(current);
      if (expanded) next.add(entryId);
      else next.delete(entryId);
      return next;
    });
    // A reader opening Scient members must not lose them to the parent's fold at settlement.
    if (expanded && runId !== undefined) {
      setRunFolds((current) => expandRunFold(current, runId));
    }
  };
  // SCIENT-FORK:END
  const [minimapStripMap] = useState(() => new Map<string, HTMLSpanElement>());
  const visibleMinimapStrips = useRef(new Set<HTMLSpanElement>());
  const [disclosureToggleSettling, setDisclosureToggleSettling] = useState(false);
  // SCIENT-FORK:START — the reader's own scrolling input, held until their movement has
  // stopped: a drag, an animated wheel notch or key scroll moves for several frames.
  const readerInputRef = useRef(false);
  const scrollbarHeldRef = useRef(false);
  const lastBookkeepingScrollRef = useRef<number | null>(null);
  const stillFramesRef = useRef(0);
  // Schedules a bookkeeping pass; set once the per-frame scheduler exists.
  const scheduleBookkeepingRef = useRef<() => void>(() => {});
  // SCIENT-FORK:END
  const disclosureAnchorKeyRef = useRef<string | null>(null);
  const disclosureSettleFrameRef = useRef<number | null>(null);
  const disclosureSettleSecondFrameRef = useRef<number | null>(null);
  const normalizedFindQuery = findQuery.trim();
  const findActive = findExpanded;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels pending disclosure-settle animation frames when the timeline unmounts
  useEffect(() => {
    return () => {
      if (disclosureSettleFrameRef.current !== null) {
        ownerWindow.cancelAnimationFrame(disclosureSettleFrameRef.current);
      }
      if (disclosureSettleSecondFrameRef.current !== null) {
        ownerWindow.cancelAnimationFrame(disclosureSettleSecondFrameRef.current);
      }
    };
  }, [ownerWindow]);

  // SCIENT-FORK:START — a toggle never pins the end; the toggled row keeps its place
  // (no settling identity, no end pin).
  const suspendEndScrollMaintenanceForDisclosure = (anchorKey: string) => {
    disclosureAnchorKeyRef.current = anchorKey;
    setDisclosureToggleSettling(true);
    if (disclosureSettleFrameRef.current !== null) {
      ownerWindow.cancelAnimationFrame(disclosureSettleFrameRef.current);
    }
    if (disclosureSettleSecondFrameRef.current !== null) {
      ownerWindow.cancelAnimationFrame(disclosureSettleSecondFrameRef.current);
    }
    disclosureSettleFrameRef.current = ownerWindow.requestAnimationFrame(() => {
      disclosureSettleSecondFrameRef.current = ownerWindow.requestAnimationFrame(() => {
        disclosureAnchorKeyRef.current = null;
        setDisclosureToggleSettling(false);
        disclosureSettleFrameRef.current = null;
        disclosureSettleSecondFrameRef.current = null;
      });
    });
  };
  // SCIENT-FORK:END

  const shouldRestoreVisibleContentPosition = (row: MessagesTimelineRow) => {
    const disclosureAnchorKey = disclosureAnchorKeyRef.current;
    return disclosureAnchorKey === null || row.id === disclosureAnchorKey;
  };

  const preserveDisclosurePosition = useStableCallback(
    (anchorKey: string, pauseLiveFollow = false) => {
      const list = listRef.current;
      // SCIENT-FORK:START — a toggle keeps the row in place.
      suspendEndScrollMaintenanceForDisclosure(anchorKey);
      // SCIENT-FORK:END
      if (!list || (!pauseLiveFollow && isWorking && list.getState().isFollowingEnd)) return;
      list.cancelScroll();
      list.anchorVisibleContent({ key: anchorKey });
    },
  );
  const onToggleWorkEntry = useStableCallback((anchorKey: string) => {
    preserveDisclosurePosition(anchorKey, true);
  });

  // Turn and attempt folds reveal later rows rather than growing their own row.
  const onToggleTurnFold = (runId: RunId) => {
    suspendEndScrollMaintenanceForDisclosure(`turn-fold:${runId}`);
    setRunFolds((folds) => toggleRunFold(folds, runId));
  };
  const onToggleWorkGroup = (groupId: string, anchorKey: string) => {
    preserveDisclosurePosition(anchorKey, true);
    setExpandedWorkGroupIds((existing) => {
      const next = new Set(existing);
      if (next.has(groupId)) {
        next.delete(groupId);
      } else {
        next.add(groupId);
      }
      return next;
    });
  };
  const onToggleAttemptFold = (attemptId: RunAttemptId) => {
    suspendEndScrollMaintenanceForDisclosure(`attempt-fold:${attemptId}`);
    setExpandedAttemptIds((existing) => {
      const next = new Set(existing);
      if (next.has(attemptId)) {
        next.delete(attemptId);
      } else {
        next.add(attemptId);
      }
      return next;
    });
  };

  const [observedLatestRun, setObservedLatestRun] = useState({
    identity: listIdentityKey,
    runId: latestRun?.runId,
    status: latestRun?.status,
  });
  if (
    observedLatestRun.identity !== listIdentityKey ||
    observedLatestRun.runId !== latestRun?.runId ||
    observedLatestRun.status !== latestRun?.status
  ) {
    setObservedLatestRun({
      identity: listIdentityKey,
      runId: latestRun?.runId,
      status: latestRun?.status,
    });
    const { runId, status } = observedLatestRun;
    if (observedLatestRun.identity === listIdentityKey && latestRun && runId && status) {
      setRunFolds((folds) => runFoldsAfterLatestRunChange(folds, { runId, status }, latestRun));
    }
  }

  const preferredToolCallVisibility = useClientSettings((settings) => settings.toolCallVisibility);
  // Find shows Zen as `hideAll`, but Zen ignores this toggle either way.
  const foldBackgroundUpdates = useClientSettings(
    (settings) => settings.foldBackgroundUpdates && settings.toolCallVisibility !== "zen",
  );
  const screenReaderAnnouncements = useClientSettings(
    (settings) => settings.screenReaderAnnouncements,
  );
  const toolCallVisibility =
    findActive && preferredToolCallVisibility === "zen" ? "hideAll" : preferredToolCallVisibility;
  const revealedMessageId = citationRequest?.citation.messageId ?? null;
  // Imported turns and post-steer work fold under synthetic keys, not the entries' run ids.
  const findFoldRunIds = findActive
    ? timelineTurnFoldRunIdsByEntryId(
        {
          timelineEntries,
          latestRun,
          runningRunId,
          isWorking,
          runlessWorkActive,
          toolCallVisibility,
          foldBackgroundUpdates,
          revealedMessageId,
        },
        m,
      )
    : null;
  const activeFindRunId =
    findActive && activeFindMatch ? findFoldRunIds?.get(activeFindMatch.entryId) : undefined;
  const [expandedFindRunId, setExpandedFindRunId] = useState<RunId | undefined>();
  if (expandedFindRunId !== activeFindRunId) {
    setExpandedFindRunId(activeFindRunId);
    if (activeFindRunId) {
      setRunFolds((folds) => expandRunFold(folds, activeFindRunId));
    }
  }
  // A cited response folded inside a turn opens its fold once per activation;
  // the user can fold it again. Only a citation that can still land opens one.
  // The marker stops the O(entries) fold lookup once the entry is found, since
  // the href stays in the URL after the citation settles.
  const [citationExpandedFor, setCitationExpandedFor] = useState<string | null>(null);
  // Back/Forward can restore an earlier activation key, so the marker clears
  // between activations and a revisit opens the fold again.
  if (!citationRequest && citationExpandedFor !== null) setCitationExpandedFor(null);
  const citedEntry =
    citationRequest &&
    citationExpandedFor !== citationRequest.key &&
    citationHistory._tag !== "failed"
      ? timelineEntries.find(
          (entry) =>
            (entry.kind === "message" &&
              entry.message.role === "assistant" &&
              entry.message.id === citationRequest.citation.messageId) ||
            ((entry.kind === "html-render" ||
              entry.kind === "sent-message" ||
              entry.kind === "proposed-plan") &&
              entry.id === citationRequest.citation.messageId),
        )
      : undefined;
  if (citationRequest && citedEntry) {
    const citedRunId = (
      findFoldRunIds ??
      timelineTurnFoldRunIdsByEntryId(
        {
          timelineEntries,
          latestRun,
          runningRunId,
          isWorking,
          runlessWorkActive,
          toolCallVisibility,
          foldBackgroundUpdates,
          revealedMessageId,
        },
        m,
      )
    ).get(citedEntry.id);
    setCitationExpandedFor(citationRequest.key);
    if (citedRunId) {
      setRunFolds((folds) => expandRunFold(folds, citedRunId));
    }
    const citedAttempt = citedEntry.attempt;
    if (citedAttempt?.status === "superseded") {
      setExpandedAttemptIds((previous) =>
        previous.has(citedAttempt.id) ? previous : new Set(previous).add(citedAttempt.id),
      );
    }
  }
  const { expandedRunIds } = activeFindRunId
    ? expandRunFold(paintedRunFolds, activeFindRunId)
    : paintedRunFolds;

  const activeFindAttemptId = activeFindMatch
    ? timelineEntries.find((entry) => entry.id === activeFindMatch.entryId)?.attempt?.id
    : undefined;
  const [expandedFindAttemptId, setExpandedFindAttemptId] = useState<RunAttemptId | undefined>();
  if (expandedFindAttemptId !== activeFindAttemptId) {
    setExpandedFindAttemptId(activeFindAttemptId);
    if (activeFindAttemptId) {
      setExpandedAttemptIds((previous) =>
        previous.has(activeFindAttemptId) ? previous : new Set(previous).add(activeFindAttemptId),
      );
    }
  }
  const visibleExpandedAttemptIds =
    activeFindAttemptId && !paintedExpandedAttemptIds.has(activeFindAttemptId)
      ? new Set(paintedExpandedAttemptIds).add(activeFindAttemptId)
      : paintedExpandedAttemptIds;

  // SCIENT-FORK:START — match the row header's liveness so a finished
  // sub-agent stops reading as live work.
  const subagentWorkflowIds = subagentWorkflowIdsFor(agentPanelModel);
  // SCIENT-FORK:END
  const isVisiblePendingApproval = (approval: PendingApproval) =>
    !heldApprovalRequestIds?.has(approval.requestId);
  const pendingApprovalRequestIds = new Set(
    pendingApprovals.filter(isVisiblePendingApproval).map((approval) => approval.requestId),
  );
  // The finished run the loaded history starts inside. A folded run's anchor is its start.
  const firstWork = timelineEntries.find((entry) => timelineEntryRunId(entry) !== null);
  const cutOffRunId =
    historyControls?.hasMoreHistory &&
    firstWork !== undefined &&
    !(firstWork.kind === "work" && firstWork.entry.projectedItem?.item.deferredWork)
      ? timelineEntryRunId(firstWork)
      : null;
  const cutOffRun = runsProp.find((run) => run.id === cutOffRunId && run.completedAt !== null);
  const rawRows = useIncrementalTimelineRows(`${listIdentityKey}\0${workspaceRoot ?? ""}`, {
    timelineEntries,
    pendingApprovalRequestIds,
    latestRun,
    cutOffRun,
    runningRunId,
    expandedRunIds,
    subagentRequests,
    workflowAgents,
    expandedAttemptIds: visibleExpandedAttemptIds,
    expandedWorkGroupIds: paintedExpandedWorkGroupIds,
    isWorking,
    stale,
    runlessWorkActive,
    activeTurnStartedAt,
    turnDiffSummaries,
    supportsConversationRollback,
    // SCIENT-FORK:START
    hasForkBaseline,
    forkBaselineAssistantMessageId,
    contextTransfers,
    subagentWorkflowIds,
    // SCIENT-FORK:END
    threadStartCheckpointAvailable,
    historyGaps: historyControls?.gaps?.length ? historyControls.gaps : undefined,
    availableRevertTurnCounts,
    worktreeSetup,
    toolCallVisibility,
    foldBackgroundUpdates,
    revealedMessageId,
  });
  // SCIENT-FORK:START — a finished turn's working header closes its space (chat/workingRowExit.ts).
  const stableRows = useStableRows(rawRows, listIdentityKey);
  const { rows, exit: workingRowExit } = useWorkingRowExit(stableRows, listIdentityKey);
  // SCIENT-FORK:END
  const readAloudSettings = useClientSettings((settings) => settings.readAloud);
  // Read aloud reads only finished replies, as the reply's own button does.
  const readableText = (messageId: string) => {
    const row = rows.find(
      (candidate) => candidate.kind === "message" && candidate.message.id === messageId,
    );
    return row?.kind === "message" &&
      row.message.role === "assistant" &&
      !row.message.streaming &&
      row.message.text.trim()
      ? row.message.text
      : null;
  };
  const readFromHere =
    readAloudSettings.provider === "off"
      ? undefined
      : {
          canRead: (messageId: string) => readableText(messageId) !== null,
          read: (messageId: string, node: Node, offset: number) => {
            const markdown = readableText(messageId);
            if (markdown === null) return;
            const id = `${routeThreadKey}:${messageId}`;
            const from = readAloudSourceAt(id, markdown, node, offset);
            void readAloudController
              .start(id, markdown, readAloudSettings, from ?? undefined, from !== null, undefined, {
                windowsDrivePaths,
                appOrigins: threadLinkOrigins(activeThreadEnvironmentId),
              })
              .then(() => toastReadAloudError(id, gt`Could not read aloud`));
          },
        };
  const matchedApprovalRequestIds = new Set<string>();
  for (const row of pendingApprovalRequestIds.size > 0 ? rows : []) {
    const entries =
      row.kind === "work" ? row.groupedEntries : row.kind === "work-live" ? [row.entry] : [];
    for (const entry of entries) {
      const item = entry.projectedItem?.item;
      if (item?.type === "approval_request") matchedApprovalRequestIds.add(item.requestId);
    }
  }
  const unmatchedPendingApprovals = pendingApprovals.filter(
    (approval) =>
      isVisiblePendingApproval(approval) && !matchedApprovalRequestIds.has(approval.requestId),
  );
  // SCIENT-FORK:START — ChatView owns the follow; a finished one ends there too.
  // A finished reveal (revealed or cancelled) no longer holds off idle end keeping.
  const [finishedRevealPromptId, setFinishedRevealPromptId] = useState<string | null>(null);
  // Where the reader last was, for the follow to rejoin only on arriving at the end.
  const readerEndRef = useRef<{ threadKey: string; atEnd: boolean } | null>(null);
  const onFollowFinished = responseFollow?.onFinished;
  const onRevealFinished = (promptId: string) => {
    setFinishedRevealPromptId(promptId);
    // A follow that ended stays ended until the reader leaves the end and comes back.
    readerEndRef.current = { threadKey: listIdentityKey, atEnd: true };
    onFollowFinished?.(promptId);
    // The saved reading position records a follow still going: save it again
    // now, rather than at the reader's next scroll or the next content change.
    scheduleBookkeepingRef.current();
  };
  const revealActive =
    readingFollowPromptId !== null && finishedRevealPromptId !== readingFollowPromptId;
  // SCIENT-FORK:END
  // The list can attach twice on a cold open; a restore holding the first viewport would
  // release follow where nothing listens. The reading follow listens to its navigation too.
  const [attachedViewport, setAttachedViewport] = useState<TimelineViewport | null>(null);
  // SCIENT-FORK:START
  // The follow settles with the prompt's own run, and says what it follows.
  const followingPromptId = useBoundedAnswerFollow({
    listRef,
    viewport: attachedViewport,
    rows,
    promptMessageId: readingFollowPromptId,
    responseSettled: responseFollow ? responseFollow.settled : !isWorking,
    suspended:
      findActive || timelinePositioningPending || restoringThreadPosition || positionHistoryLoading,
    composerInset: contentInsetEndAdjustment,
    followResponse: responseFollow !== undefined,
    joined: responseFollow?.joined ?? 0,
    onFinished: onRevealFinished,
  });
  // SCIENT-FORK:END
  // Run status/timestamps change per stream event; keep them out of shared row context.
  const runs = useStableHandoffRuns(runsProp);
  const minimapItems = deriveTimelineMinimapItems(rows);
  const minimapRowIndices = minimapItems.map((item) => item.rowIndex);
  // SCIENT-FORK:START — opening at the last user message (openThreadsAtLastUserMessage) applies
  // where the reader left the thread at its end, or never read it. Judged by where they actually
  // were, before the restore reads a saved message again (atEnd below): a reading position in
  // history, or a follow they left, is restored as without the preference.
  const opensAtLastUserMessage =
    openAtLastUserMessageAtOpening &&
    rememberedPosition?.atEnd !== false &&
    !rememberedPosition?.followingPromptId;
  // Otherwise restore by message identity, paging in older history (chat/readerScrolling.ts).
  const { restoreRowIndex, restoreOffset, waitingForReadingHistory } = useReadingRestoreTarget({
    rows,
    // An opening at the last user message neither reads nor pages for the saved message.
    rememberedPosition: opensAtLastUserMessage ? undefined : rememberedPosition,
    restoringThreadPosition,
    positionHistoryLoading,
    loadEarlier,
    listIdentityKey,
    readingHistoryPages,
    setReadingHistoryPages,
    requestedReadingPages,
  });
  // SCIENT-FORK:END
  // A long turn can page its user message out; that thread opens at the end like any other.
  const lastUserMessageIndex = opensAtLastUserMessage ? lastUserMessageRowIndex(rows) : -1;
  const anchorLastUserMessage = lastUserMessageIndex >= 0;
  const openingRowIndex = anchorLastUserMessage ? lastUserMessageIndex : restoreRowIndex;
  const restoringAlwaysRender =
    restoringThreadPosition && openingRowIndex >= 0 ? { indices: [openingRowIndex] } : undefined;
  const empty =
    rows.length === 0 &&
    unmatchedPendingApprovals.length === 0 &&
    !isWorking &&
    parentThreadLink === null &&
    historyControls === undefined &&
    footer === null;
  // The Scient viewport restores reading position separately. Keep the measured list
  // across cold switches, with no rows from the previous thread.
  const [listMounted, setListMounted] = useState(!empty);
  const loading = empty && syncing && hideEmptyPlaceholder;
  const showsEmptyState = empty && !(loading && listMounted);
  if (listMounted === showsEmptyState) setListMounted(!showsEmptyState);
  const viewportRef = useRef<TimelineViewport | null>(null);
  const navigateTimeline = () => viewportRef.current?.navigate({ releasesFollow: true });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Lends the read-aloud player a way back to a reply that virtualization unmounted.
  useEffect(
    () =>
      setReadAloudRevealer((id) => {
        const index = rows.findIndex(
          (row) => row.kind === "message" && `${routeThreadKey}:${row.message.id}` === id,
        );
        if (index === -1) return false;
        // SCIENT-FORK: a reveal is a navigation, so it releases follow like the minimap.
        viewportRef.current?.navigate({ releasesFollow: true });
        void listRef.current?.scrollToIndex({
          index,
          animated: !ownerWindow.matchMedia("(prefers-reduced-motion: reduce)").matches,
          viewOffset: TIMELINE_MINIMAP_TARGET_OFFSET,
        });
        return true;
      }),
    [rows, routeThreadKey, listRef, ownerWindow],
  );
  // SCIENT-FORK:START — the restore waits while older history pages in for its saved message.
  const restoreReady =
    restoringThreadPosition &&
    rows.length > 0 &&
    !positionHistoryLoading &&
    !waitingForReadingHistory;
  // The unkeyed list positions an opening frames after its rows commit, so it would first paint
  // at the previous thread's offset. Until it reports positioned (at most OPENING_REVEAL_FALLBACK_MS)
  // a cover hides it, shields it from blind presses and passes the wheel on; the list stays
  // readable and focusable.
  const hiddenForOpening =
    restoringThreadPosition && rows.length > 0 && openingShownKey !== listIdentityKey;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- bounds how long an opening stays covered if it never reports positioned
  useEffect(() => {
    if (!hiddenForOpening) return;
    const timer = window.setTimeout(
      () => setOpeningShownKey(listIdentityKey),
      OPENING_REVEAL_FALLBACK_MS,
    );
    return () => window.clearTimeout(timer);
  }, [hiddenForOpening, listIdentityKey]);
  // SCIENT-FORK:END

  // Z: syncs LegendList's scroll position with which thread it shows. The list
  // is not keyed per thread and reports no "new data" event, and the restore
  // must land before paint, after LegendList's own layout effects applied the
  // new data. A citation request that arrives mid-restore takes over.
  const { findOpenAtOpening } = identityChanged ? { findOpenAtOpening: findOpen } : listState;
  // SCIENT-FORK:START — the reader navigating while older history loads keeps their place: the
  // restore waiting for it is given up.
  const awaitingRestoreHistory =
    restoringThreadPosition && (positionHistoryLoading || waitingForReadingHistory);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for reader navigation on the attached viewport while a restore waits for history
  useEffect(() => {
    if (!awaitingRestoreHistory || !attachedViewport) return;
    return attachedViewport.subscribe(() => setPositionedThreadKey(listIdentityKey));
  }, [attachedViewport, awaitingRestoreHistory, listIdentityKey]);
  // SCIENT-FORK:END
  const reportLeftEnd = useStableCallback(() => onIsAtEndChange(false));
  const releaseFollowAfterFindJump = () => {
    if (readerAtReadingEndNow()) return;
    navigateTimeline();
    reportLeftEnd();
  };
  const [heldOpeningTarget, setHeldOpeningTarget] = useState<{
    readonly identity: string;
    readonly target: TimelineRowTarget;
    // SCIENT-FORK:START — the send anchor and follow when the hold began: ChatView keeps a saved
    // anchor across thread switches, so only a new one means a send.
    readonly anchorMessageId: MessageId | null;
    readonly followPromptId: string | null;
    // SCIENT-FORK:END
  } | null>(null);
  // Another thread, a sent message or a citation jump owns the position from then on.
  if (
    heldOpeningTarget &&
    (heldOpeningTarget.identity !== listIdentityKey ||
      // SCIENT-FORK:START — a send's placement or a follow that started (an arrived prompt).
      (anchorMessageId !== null && anchorMessageId !== heldOpeningTarget.anchorMessageId) ||
      timelinePositioningPending ||
      (readingFollowPromptId !== null &&
        readingFollowPromptId !== heldOpeningTarget.followPromptId) ||
      // SCIENT-FORK:END
      citationRequest !== null)
  ) {
    setHeldOpeningTarget(null);
  }
  // SCIENT-FORK:START — while the opening user message is held, idle end keeping and joining a
  // working thread's follow at the end leave the view to the hold.
  const openingAnchorHeld = heldOpeningTarget !== null;
  // SCIENT-FORK:END
  // SCIENT-FORK:START — read when the restore starts; streamed rows must not restart it.
  const restoreInputs = {
    restoreRowIndex,
    restoreOffset,
    anchorMessageId,
    composerInset: contentInsetEndAdjustment,
    onResumeFollow: responseFollow?.onResume,
    opensAtLastUserMessage,
    anchorLastUserMessage,
    readingFollowPromptId,
  };
  const restoreInputsRef = useRef(restoreInputs);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors the latest restore inputs for the restore effect below, which runs after this one
  useLayoutEffect(() => {
    restoreInputsRef.current = restoreInputs;
  });
  // A running restore, cleared the moment it reports the thread positioned: the reader's scroll
  // that ends it is the reading position to keep, before the positioned state commits.
  const restoreRunningRef = useRef(false);
  // A short cached timeline can be read immediately, even offline. If its sync
  // expands it, apply the original opening target once more unless the reader
  // already navigated. Never keep the opening cover or disable Find while waiting.
  const [shortOpening, setShortOpening] = useState<string | null>(null);
  if (shortOpening !== null && (shortOpening !== listIdentityKey || !syncing)) {
    setShortOpening(null);
    if (shortOpening === listIdentityKey && !findActive && !citationRequest && !anchorMessageId) {
      setPositionedThreadKey(null);
    }
  }
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancel a pending sync restore on reader navigation
  useLayoutEffect(() => {
    if (shortOpening !== listIdentityKey || !attachedViewport) return;
    return attachedViewport.subscribe(() => setShortOpening(null));
  }, [shortOpening, listIdentityKey, attachedViewport]);
  // SCIENT-FORK:END
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- restores LegendList's scroll position for the shown thread before paint, after the list's own layout
  useLayoutEffect(() => {
    const list = listRef.current;
    const viewport = attachedViewport;
    if (!restoreReady || !list || !viewport) return;
    const {
      restoreRowIndex,
      restoreOffset,
      anchorMessageId,
      composerInset,
      onResumeFollow,
      opensAtLastUserMessage,
      anchorLastUserMessage,
      readingFollowPromptId,
    } = restoreInputsRef.current;
    // SCIENT-FORK:START — positions are found by message identity (chat/readerScrollPolicy.ts).
    // A first prompt being placed owns the view; a reader who left while following returns to
    // where that follow is now, and it carries on (chat/liveFollowOffset.ts).
    if (anchorMessageId !== null && !rememberedPosition) {
      setPositionedThreadKey(listIdentityKey);
      return;
    }
    restoreRunningRef.current = true;
    const onPositioned = (threadKey: string) => {
      restoreRunningRef.current = false;
      if (
        syncing &&
        !findOpenAtOpening &&
        !citationRequest &&
        !anchorMessageId &&
        timelineEndBandCoversScrollRange(list.getState())
      ) {
        // Reposition after sync without covering a thread the reader has already seen.
        setOpeningShownKey(threadKey);
        setShortOpening(threadKey);
      }
      setPositionedThreadKey(threadKey);
    };
    const followingPromptId = rememberedPosition?.followingPromptId;
    if (followingPromptId && citationRequest === null) {
      return startFollowResume({
        list,
        viewport,
        composerInset,
        promptId: followingPromptId,
        onPositioned,
        onResumed: () => onResumeFollow?.(followingPromptId),
        listIdentityKey,
      });
    }
    // The saved message is read again even when the reader was at the end: what arrived since
    // waits below. A saved message gone for good (a revert, a deleted turn) opens at the end.
    // An opening at the last user message lands there, or at the end without one.
    const found = restoreRowIndex >= 0;
    const position = rememberedPosition && {
      ...rememberedPosition,
      atEnd: opensAtLastUserMessage || !found,
    };
    // SCIENT-FORK:END
    // SCIENT-FORK: an opening that settles at the end lets the reader move away from it.
    const stopWatchingEnd =
      position?.atEnd !== false && !anchorLastUserMessage ? watchReaderLeavingEnd(viewport) : null;
    const stopRestore = startTimelinePositionRestore({
      list,
      viewport,
      listIdentityKey,
      // SCIENT-FORK: the list never opens at its end on its own (initialScrollAtEnd below).
      listOpenedOn: null,
      rememberedPosition: position,
      citationPending: citationRequest !== null,
      releaseForFind: findOpenAtOpening,
      // SCIENT-FORK:START
      resolveRow: () => (found ? { index: restoreRowIndex, offsetWithinRow: restoreOffset } : null),
      onUnsettled: setAbandonedPositionKey,
      // SCIENT-FORK:END
      anchorLastUserMessage,
      onLeftEnd: reportLeftEnd,
      onAnchored: (target) =>
        setHeldOpeningTarget({
          identity: listIdentityKey,
          target,
          // SCIENT-FORK:START
          anchorMessageId,
          followPromptId: readingFollowPromptId,
          // SCIENT-FORK:END
        }),
      // SCIENT-FORK: the opening cover lifts once the user message first sits in place; other
      // openings stay covered until positioned.
      onAligned: anchorLastUserMessage ? () => setOpeningShownKey(listIdentityKey) : () => {},
      // SCIENT-FORK: the restore's end is seen at once (restoreRunningRef).
      onPositioned,
    });
    return () => {
      // SCIENT-FORK:START
      restoreRunningRef.current = false;
      // SCIENT-FORK:END
      stopRestore();
      stopWatchingEnd?.();
    };
  }, [
    attachedViewport,
    citationRequest,
    findOpenAtOpening,
    listIdentityKey,
    listRef,
    rememberedPosition,
    reportLeftEnd,
    restoreReady,
    syncing,
  ]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the opening user message in place as LegendList's rows resize after the restore
  useLayoutEffect(() => {
    const list = listRef.current;
    const viewport = attachedViewport;
    if (!heldOpeningTarget || heldOpeningTarget.identity !== listIdentityKey || !list || !viewport)
      return;
    return holdTimelineRowTarget({
      list,
      viewport,
      target: heldOpeningTarget.target,
      onDone: () => setHeldOpeningTarget(null),
    });
  }, [attachedViewport, heldOpeningTarget, listIdentityKey, listRef]);
  // SCIENT-FORK:START — report the positioned thread to a landing fork.
  const positionedListThreadKey = settledListThreadKey({
    listThreadKey: listIdentityKey,
    listLoaded: readingListLoaded,
    restoring: restoringThreadPosition,
    abandonedThreadKey: abandonedPositionKey,
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports the positioned thread to the landing fork after the list commits its position
  useLayoutEffect(() => {
    onPositionedThreadKeyChange?.(positionedListThreadKey);
  }, [onPositionedThreadKeyChange, positionedListThreadKey]);
  // SCIENT-FORK:END

  const [timelineViewportElement, setTimelineViewportElement] = useState<HTMLDivElement | null>(
    null,
  );
  // SCIENT-FORK:START — a click or key in the timeline can open or close content; idle end
  // keeping pauses briefly after one (chat/readerScrolling.ts).
  const [interactionSettling, settleInteraction] = useInteractionSettling(timelineViewportElement);
  // SCIENT-FORK:END
  const [timelineScrollNode, setTimelineScrollNode] = useState<HTMLElement | null>(null);
  const {
    target: readyCitationRequest,
    positioning: citationPositioning,
    onListLoad: onCitationListLoad,
    alwaysRender: citationAlwaysRender,
  } = useAssistantCitationTarget({
    request: citationRequest,
    phase: citationRequest
      ? resolveCitationPhase({
          history: citationHistory,
          messageId: citationRequest.citation.messageId,
          entries: timelineEntries,
          rows,
        })
      : null,
    viewport: timelineViewportElement,
    onManualNavigation: navigateTimeline,
  });
  const [findListReady, setFindListReady] = useState(false);
  const handleListLoad = () => {
    onCitationListLoad();
    setFindListReady(true);
    // SCIENT-FORK: saves and a landing fork wait for the loaded list (scient-fork/forkLanding.ts).
    setReadingListLoaded(true);
  };
  // SCIENT-FORK:START — the followed prompt stays rendered while its response is followed.
  const followPromptIndex = readingFollowPromptId
    ? rows.findIndex((row) => row.kind === "message" && row.message.id === readingFollowPromptId)
    : -1;
  const followAlwaysRender = followPromptIndex >= 0 ? { indices: [followPromptIndex] } : undefined;
  // SCIENT-FORK:END
  const [minimapHasPersistentGutter, setMinimapHasPersistentGutter] = useState(false);
  // Every full-screen viewer reports false when it unmounts, so a row that leaves the list
  // while full screen releases its pin too.
  const onAppFullscreenChange = (rowId: string, fullscreen: boolean) => {
    setFullscreenAppRowId((current) => (fullscreen ? rowId : current === rowId ? null : current));
  };
  const selectedRowIds = useSelectedTimelineRowIds(timelineViewportElement);
  const alwaysRenderIndices = [
    ...(restoringAlwaysRender?.indices ?? []),
    ...timelineRowSpanIndices(rows, selectedRowIds),
    // SCIENT-FORK: the followed prompt's pin.
    ...(followAlwaysRender?.indices ?? []),
  ];
  // Screen readers can only reach headings in the DOM. Keeping the first and
  // last messages mounted lets heading navigation wrap to either end.
  const firstMessageRow = rows.find(isMessageRow);
  const lastMessageRow = rows.findLast(isMessageRow);
  const alwaysRenderKeys = [
    ...(firstMessageRow ? [firstMessageRow.id] : []),
    ...(lastMessageRow && lastMessageRow !== firstMessageRow ? [lastMessageRow.id] : []),
    ...(citationAlwaysRender?.keys ?? []),
    ...(fullscreenAppRowId === null ? [] : [fullscreenAppRowId]),
    ...new Set(
      [...playingAudioRows].filter(([audio]) => audio.isConnected).map(([, rowId]) => rowId),
    ),
  ];
  const alwaysRender =
    alwaysRenderIndices.length === 0 && alwaysRenderKeys.length === 0
      ? undefined
      : {
          ...(alwaysRenderIndices.length === 0 ? {} : { indices: alwaysRenderIndices }),
          ...(alwaysRenderKeys.length === 0 ? {} : { keys: alwaysRenderKeys }),
        };
  const [minimapHitStrip, setMinimapHitStrip] = useState({ left: 0, width: 0 });
  const minimapRef = useRef<ComponentRef<typeof TimelineMinimap>>(null);
  useImperativeHandle(turnNavigationRef, () => ({
    step: (direction) => minimapRef.current?.step(direction) ?? false,
  }));
  const handleAnchorReady = (info: { anchorIndex: number | undefined }) => {
    if (anchorMessageId !== null && info.anchorIndex !== undefined) {
      onAnchorReady(anchorMessageId, info.anchorIndex);
    }
  };
  const handleAnchorSizeChanged = (size: number) => {
    if (anchorMessageId !== null) {
      onAnchorSizeChanged(anchorMessageId, size);
    }
  };
  // Rows that are not loaded may hold the thread's first message, so a message sent below them is
  // a follow-up. Remembered per message: loading that history later must not pin it after all.
  const [followUpAnchorId, setFollowUpAnchorId] = useState<MessageId | null>(null);
  const anchorIsFollowUp =
    anchorMessageId !== null &&
    (followUpAnchorId === anchorMessageId || historyControls?.hasMoreHistory === true);
  if (anchorIsFollowUp && followUpAnchorId !== anchorMessageId) {
    setFollowUpAnchorId(anchorMessageId);
  }
  const anchoredEndSpaceConfig = resolveChatListAnchoredEndSpace(
    rows,
    anchorIsFollowUp ? null : anchorMessageId,
    (row) => (row.kind === "message" && row.message.role === "user" ? row.message.id : null),
    { anchorOffset: CHAT_TIMELINE_ANCHOR_OFFSET },
  );
  const anchoredEndSpace = anchoredEndSpaceConfig
    ? {
        ...anchoredEndSpaceConfig,
        onReady: handleAnchorReady,
        onSizeChanged: handleAnchorSizeChanged,
      }
    : undefined;
  const maintainVisibleContentPosition = {
    data: true,
    size: true,
    // SCIENT-FORK: a disclosure toggle restores only its own row.
    shouldRestorePosition: shouldRestoreVisibleContentPosition,
  };

  // SCIENT-FORK:START — remember the reading position by row identity; the unread badge's
  // unit; where the reader rests at the reading end.
  const saveReadingPosition = useSaveReadingPosition({
    listRef,
    restoringThreadPosition,
    readingListLoaded,
    positionHistoryLoading: positionHistoryLoading || shortOpening === listIdentityKey,
    citationPositioning,
    timelinePositioningPending,
    runningRunId,
    turnUnfinished,
    followingPromptId,
    rows,
    listIdentityKey,
    anchorMessageId,
    contentInsetEndAdjustment,
    paintedRunFolds,
    paintedExpandedWorkGroupIds,
    paintedExpandedAttemptIds,
    workGroupViewState,
  });
  // Each response's latest message: the unit the unread badge counts.
  const responseEndMessageIds = deriveTerminalAssistantMessageIds(timelineEntries);
  // Where the reader last rested at the reading end: the on-screen distance
  // to the end of the last message's text, and where that end sat in the
  // content. Null when not at the end.
  const restingAtReadingEndRef = useRef<RestingAtReadingEnd | null>(null);
  // SCIENT-FORK:END
  const refreshMinimap = useStableCallback(() => {
    const state = listRef.current?.getState?.();
    if (restoringThreadPosition || state?.data !== rows) return;
    if (!state || minimapItems.length === 0) {
      return;
    }

    const firstBufferedIndex = state.startBuffered;
    const firstBufferedRow: HTMLElement | undefined =
      firstBufferedIndex == null ? undefined : state.elementAtIndex(firstBufferedIndex);
    const firstBufferedTop =
      firstBufferedIndex == null ? undefined : state.positionAtIndex(firstBufferedIndex);
    const viewport = listRef.current?.getScrollableNode() ?? undefined;
    // Cached row positions exclude the header and pending scroll adjustments.
    const scroll =
      firstBufferedRow && viewport && firstBufferedTop !== undefined
        ? firstBufferedTop +
          viewport.getBoundingClientRect().top -
          firstBufferedRow.getBoundingClientRect().top
        : state.scroll;
    const visibleRange = resolveTimelineMinimapVisibleRange({ ...state, scroll });
    // Long threads share a strip between items; it is in view if any of them is.
    const stripsInView = new Set<HTMLSpanElement>();
    for (const [index, item] of minimapItems.entries()) {
      const inView = isTimelineMinimapTurnVisible(
        item.rowIndex,
        minimapItems[index + 1]?.rowIndex,
        visibleRange.start,
        visibleRange.end,
      );
      if (!inView) continue;
      const strip = minimapStripMap.get(item.id);
      if (strip) stripsInView.add(strip);
    }
    for (const strip of visibleMinimapStrips.current) {
      if (!stripsInView.has(strip)) strip.dataset.inView = "false";
    }
    for (const strip of stripsInView) {
      if (strip.dataset.inView !== "true") strip.dataset.inView = "true";
    }
    visibleMinimapStrips.current = stripsInView;
    // Ignore rows ending within the offset minimap navigation leaves above its target, or
    // Next turn keeps retargeting the same row. 1px absorbs device-pixel scroll rounding.
    const currentInset = TIMELINE_MINIMAP_TARGET_OFFSET + 1;
    const currentRange = resolveTimelineMinimapVisibleRange({
      ...state,
      scroll: scroll + currentInset,
      scrollLength: state.scrollLength - currentInset,
    });
    const nextCurrentIndex = resolveTimelineMinimapCurrentIndex({
      visibleStart: currentRange.start,
      visibleEnd: currentRange.end,
      rowIndices: minimapRowIndices,
    });
    minimapRef.current?.setCurrentIndex(nextCurrentIndex);
    // The exact bottom, not the follow re-arm zone: Next can still scroll inside that zone.
    minimapRef.current?.setAtEnd(
      viewport !== undefined &&
        viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <= 1,
    );
  });

  const minimapRefreshFrameRef = useRef<number | null>(null);
  const scheduleMinimapRefresh = useStableCallback(() => {
    if (minimapRefreshFrameRef.current !== null) return;
    // LegendList recycles row containers before React commits their positions.
    minimapRefreshFrameRef.current = ownerWindow.requestAnimationFrame(() => {
      minimapRefreshFrameRef.current = null;
      refreshMinimap();
    });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the minimap skips refreshes until the restore commits, and the restore can land without a scroll event
  useLayoutEffect(() => {
    if (!restoringThreadPosition) scheduleMinimapRefresh();
  }, [restoringThreadPosition, scheduleMinimapRefresh]);

  const gapSeamsByRow = historyGapSeamsByRow(
    historyControls?.gaps,
    rows,
    timelineRowHistoryEndOrdinal,
    (row) => (row.kind === "turn-fold" && !row.expanded ? row.runId : undefined),
  );
  // SCIENT-FORK: Scient's restore, its history paging and placements hold the auto-load.
  const historyAutoLoadSuppressed =
    restoringThreadPosition ||
    positionHistoryLoading ||
    timelinePositioningPending ||
    findActive ||
    citationPositioning ||
    anchoredEndSpace !== undefined;
  const historyAutoLoadRef = useRef<ThreadHistoryAutoLoadState>(
    INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE,
  );
  const autoLoadThreadKeyRef = useRef(listIdentityKey);
  const autoLoadSettleFrameRef = useRef<number | null>(null);
  // SCIENT-FORK: the list's headerSize listener keeps this; metrics run the reading bookkeeping.
  const headerSizeRef = useRef(0);
  const cancelAutoLoadSettleFrame = () => {
    if (autoLoadSettleFrameRef.current !== null) {
      ownerWindow.cancelAnimationFrame(autoLoadSettleFrameRef.current);
      autoLoadSettleFrameRef.current = null;
    }
  };
  const dispatchHistoryAutoLoad = (type: "scroll" | "intent-up" | "sync" | "layout-settled") => {
    if (historyControls === undefined && historyAutoLoadRef.current.phase === "idle") return;
    const listState = listRef.current?.getState?.();
    const scrollNode = listRef.current?.getScrollableNode();
    if (!listState || !scrollNode || listState.data !== rows) return;
    const viewport: ThreadHistoryAutoLoadViewport = {
      scrollOffset: scrollNode.scrollTop,
      viewportSize: scrollNode.clientHeight,
      contentSize: scrollNode.scrollHeight,
      timestampMs: performance.now(),
      suppressed: historyAutoLoadSuppressed,
    };
    const gaps: ThreadHistoryAutoLoadGap[] = [];
    if (gapSeamsByRow.size > 0 && historyControls?.onLoadGap) {
      const headerSize = headerSizeRef.current;
      for (const [rowId, seams] of gapSeamsByRow) {
        const rowPosition = rowId === null ? undefined : listState.positionByKey(rowId);
        const offset =
          rowId === null
            ? scrollNode.scrollHeight
            : rowPosition !== undefined && Number.isFinite(rowPosition)
              ? headerSize + rowPosition
              : Number.NaN;
        for (const seamItemId of seams) {
          gaps.push({ seamItemId, offset });
        }
      }
    }
    const firstRow = rows[0];
    const leadingItemId =
      firstRow === undefined
        ? null
        : firstRow.kind === "work" || firstRow.kind === "work-live"
          ? (firstRow.groupedEntries[0]?.id ?? firstRow.id)
          : firstRow.id;
    const boundary: ThreadHistoryAutoLoadBoundary = {
      hasMoreHistory: historyControls?.hasMoreHistory ?? false,
      loading: historyControls?.loading ?? false,
      error: historyControls?.error ?? null,
      leadingItemId,
      gaps,
    };
    const next = transitionThreadHistoryAutoLoad(historyAutoLoadRef.current, {
      type,
      viewport,
      boundary,
    });
    historyAutoLoadRef.current = next.state;
    if (next.effect?.type === "load" && historyControls) {
      if (next.effect.target.kind === "top") {
        historyControls.onLoadEarlier();
      } else {
        void historyControls.onLoadGap?.(next.effect.target.seamItemId);
      }
    }
  };
  const dispatchHistoryAutoLoadStable = useStableCallback(dispatchHistoryAutoLoad);

  const handleScroll = () => {
    const state = listRef.current?.getState?.();
    // SCIENT-FORK:START — Scient's saver owns message identity and active-follow state; skip in-flight placements.
    // An upstream raw save would overwrite it. Share reader input, end reports, unread counts and room release
    // through readerScrolling and readerScrollPolicy.
    if (restoringThreadPosition || positionHistoryLoading || state?.data !== rows) return;
    if (syncing && followingPromptId() === null && state && timelineEndBandCoversScrollRange(state))
      return;
    saveReadingPosition();
    const viewport = listRef.current?.getScrollableNode();
    if (state && viewport && onUnreadBelowChange) {
      const messages = timelineEntries.flatMap((entry) =>
        entry.kind === "message" ? [entry.message] : [],
      );
      const unread = unreadMessagesForThread(listIdentityKey, messages, responseEndMessageIds);
      const rect = viewport.getBoundingClientRect();
      const bounds = rows.flatMap((row, index) => {
        if (row.kind !== "message" || row.message.role !== "assistant") return [];
        const element = state.elementAtIndex(index);
        const measured = element?.getBoundingClientRect();
        const top = measured?.top ?? rect.top + (state.positionAtIndex(index) ?? 0) - state.scroll;
        return [
          {
            id: row.message.id,
            top,
            bottom: measured?.bottom ?? top + (state.sizeAtIndex(index) ?? 0),
          },
        ];
      });
      onUnreadBelowChange(
        countUnreadBelow(
          unread,
          bounds,
          rect.top,
          rect.top + viewport.clientHeight - contentInsetEndAdjustment,
        ),
      );
    }
    if (state && anchorMessageId && !timelinePositioningPending) {
      const last = state.data.length - 1;
      const bottom = (state.positionAtIndex(last) ?? 0) + (state.sizeAtIndex(last) ?? 0);
      // Removing a tail wholly below the viewport cannot clamp the reading position.
      if (bottom >= state.scroll + state.scrollLength) onReleaseUnusedAnchor?.();
    }
    // Legend's scroll offset can trail the page by a frame. Read the page's own offset, or a stale
    // value reports leaving the end and then re-arriving, which rejoins a follow the reader ended.
    const liveState = state && viewport ? { ...state, scroll: viewport.scrollTop } : state;
    // The reader is at the bottom once the end's text is in view, but for at
    // most its last three lines (readerAtReadingEnd: a running turn's latest
    // content, otherwise the latest turn's answer). Reserved anchor space and
    // what trails a finished answer are not unread content.
    const isAtEnd = readerAtReadingEnd(liveState, contentInsetEndAdjustment, turnUnfinished);
    if (isAtEnd !== undefined && !citationPositioning) {
      const actionsBelow =
        !!viewport &&
        !!state &&
        answerActionsBelow(rows, state, viewport, contentInsetEndAdjustment);
      // Scrolling on up leaves the end; the control already shown stays until its own delay ends.
      onActionsBelowChange?.((shown) => actionsBelow && (isAtEnd || shown));
      onIsAtEndChange(isAtEnd);
      // Arriving at the end, or landing there on opening the thread, joins a working thread's
      // follow; a reader who stays at the end after ending it does not rejoin. An end reached
      // while the opening user message is held is not the reader's arrival: the hold ends when
      // they navigate, and arriving at the end then joins.
      const previous = readerEndRef.current;
      readerEndRef.current = { threadKey: listIdentityKey, atEnd: isAtEnd && !openingAnchorHeld };
      if (
        isAtEnd &&
        !openingAnchorHeld &&
        !timelinePositioningPending &&
        (previous?.threadKey !== listIdentityKey || !previous.atEnd)
      )
        responseFollow?.onReachedEnd();
    }
    // Whether the reader rests at the reading end, measured on screen (the
    // list's positions can trail the rendered rows by a frame).
    const restingGap = viewport
      ? readingEndGapOnScreen(state, viewport, contentInsetEndAdjustment)
      : null;
    restingAtReadingEndRef.current =
      restingGap !== null && viewport && restingGap <= readingEndAllowance(state)
        ? {
            gap: restingGap,
            contentEnd: restingGap + viewport.scrollTop,
            rowsKey: timelineRowsKey(state.data),
          }
        : null;
    // Clear the reader's input only once their movement has stopped: the
    // scrollbar released and a few frames in a row without movement. Until
    // then, keep checking every frame.
    const scrollNow = viewport?.scrollTop ?? null;
    if (readerInputRef.current) {
      const still =
        !scrollbarHeldRef.current &&
        scrollNow !== null &&
        lastBookkeepingScrollRef.current !== null &&
        Math.abs(scrollNow - lastBookkeepingScrollRef.current) <= 0.5;
      stillFramesRef.current = still ? stillFramesRef.current + 1 : 0;
      if (stillFramesRef.current >= 3) readerInputRef.current = false;
      else scheduleBookkeepingRef.current();
    }
    lastBookkeepingScrollRef.current = scrollNow;
    // SCIENT-FORK:END
    scheduleMinimapRefresh();
    if (historyControls !== undefined || historyAutoLoadRef.current.phase !== "idle") {
      dispatchHistoryAutoLoad("scroll");
    }
  };
  const handleScrollStable = useStableCallback(handleScroll);
  const historyHasMore = historyControls?.hasMoreHistory ?? false;
  const historyLoading = historyControls?.loading ?? false;
  const historyError = historyControls?.error ?? null;
  const firstHistoryRow = rows[0];
  const historyLeadingItemId =
    firstHistoryRow === undefined
      ? null
      : firstHistoryRow.kind === "work" || firstHistoryRow.kind === "work-live"
        ? (firstHistoryRow.groupedEntries[0]?.id ?? firstHistoryRow.id)
        : firstHistoryRow.id;
  const historyGapsSignature =
    historyControls?.gaps?.map((gap) => `${gap.seamItemId}:${gap.ordinal}`).join(",") ?? "";
  const syncHistoryAutoLoadStable = useStableCallback(
    (snapshot: {
      readonly threadKey: string;
      readonly hasMoreHistory: boolean;
      readonly loading: boolean;
      readonly error: string | null;
      readonly leadingItemId: string | null;
      readonly gapsSignature: string;
      readonly suppressed: boolean;
    }) => {
      if (autoLoadThreadKeyRef.current !== snapshot.threadKey) {
        autoLoadThreadKeyRef.current = snapshot.threadKey;
        cancelAutoLoadSettleFrame();
        historyAutoLoadRef.current = transitionThreadHistoryAutoLoad(historyAutoLoadRef.current, {
          type: "reset",
        }).state;
      }
      dispatchHistoryAutoLoad("sync");
      if (historyAutoLoadRef.current.phase !== "settling") {
        cancelAutoLoadSettleFrame();
        return undefined;
      }
      cancelAutoLoadSettleFrame();
      autoLoadSettleFrameRef.current = ownerWindow.requestAnimationFrame(() => {
        autoLoadSettleFrameRef.current = null;
        if (historyAutoLoadRef.current.phase === "settling") {
          dispatchHistoryAutoLoadStable("layout-settled");
        }
      });
      return () => cancelAutoLoadSettleFrame();
    },
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- syncs the imperative scroll history auto-loader with thread switches, load completion, and layout settle
  useEffect(
    () =>
      syncHistoryAutoLoadStable({
        threadKey: listIdentityKey,
        hasMoreHistory: historyHasMore,
        loading: historyLoading,
        error: historyError,
        leadingItemId: historyLeadingItemId,
        gapsSignature: historyGapsSignature,
        suppressed: historyAutoLoadSuppressed,
      }),
    [
      historyAutoLoadSuppressed,
      historyError,
      historyGapsSignature,
      historyHasMore,
      historyLeadingItemId,
      historyLoading,
      listIdentityKey,
      syncHistoryAutoLoadStable,
    ],
  );
  const citationPositioningIdentityRef = useRef<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- citation positioning suppresses onIsAtEndChange during scroll, and settling emits no further scroll event
  useLayoutEffect(() => {
    if (citationPositioning) {
      citationPositioningIdentityRef.current = listIdentityKey;
      return;
    }
    const settledSameThread = citationPositioningIdentityRef.current === listIdentityKey;
    citationPositioningIdentityRef.current = null;
    if (settledSameThread) handleScrollStable();
  }, [citationPositioning, handleScrollStable, listIdentityKey]);

  // SCIENT-FORK:START — per-frame position, unread and end bookkeeping.
  const handleScrollOnNextFrame = useReadingBookkeepingFrame({
    handleScroll,
    listRef,
    contentInsetEndAdjustment,
    restingAtReadingEndRef,
    readerInputRef,
    scheduleBookkeepingRef,
    isWorking,
    revealActive,
    interactionSettling,
    timelinePositioningPending,
    citationPositioning,
    restoringThreadPosition,
    anchoredEndSpace,
    disclosureToggleSettling,
    openingAnchorHeld,
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- re-reads LegendList's scroll position on the next frame when rows or the handler change
  useEffect(() => {
    handleScrollOnNextFrame();
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- A new scroll handler or added or removed rows move the scroll position.
  }, [handleScroll, handleScrollOnNextFrame, rows.length]);
  // A resized window or panel changes the viewport without a scroll or row event.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observes the list viewport's size with ResizeObserver to re-read the scroll position
  useEffect(() => {
    const viewport = readingListLoaded ? listRef.current?.getScrollableNode() : null;
    if (!viewport) return;
    return observeResize(viewport, handleScrollOnNextFrame);
  }, [handleScrollOnNextFrame, listRef, readingListLoaded]);
  // SCIENT-FORK:END

  const laneProbeRef = useRef<HTMLDivElement | null>(null);
  const measureTimelineGutter = (
    viewportElement: HTMLElement,
    observedLane?: HTMLElement | null,
  ) => {
    const lane =
      observedLane ??
      laneProbeRef.current ??
      viewportElement.querySelector<HTMLElement>("[data-timeline-root]");
    // ChatCanvas can shift the lane off center, so measure the gutter the minimap sits in.
    // SCIENT-FORK:START — the minimap sits at the lane's start: on the right right to left.
    const laneRect = lane?.getBoundingClientRect();
    const viewportRect = viewportElement.getBoundingClientRect();
    const sideGutter = !laneRect
      ? 0
      : getComputedStyle(viewportElement).direction === "rtl"
        ? viewportRect.right - laneRect.right
        : laneRect.left - viewportRect.left;
    // SCIENT-FORK:END
    const nextHasPersistentGutter = resolveTimelineMinimapHasPersistentGutter(sideGutter);
    setMinimapHasPersistentGutter((current) =>
      current === nextHasPersistentGutter ? current : nextHasPersistentGutter,
    );
    const nextHitStrip = resolveTimelineMinimapHitStrip(sideGutter);
    setMinimapHitStrip((current) =>
      current.left === nextHitStrip.left && current.width === nextHitStrip.width
        ? current
        : nextHitStrip,
    );
  };
  // SCIENT-FORK:START — the first frame laid out with these rows ends a history load's settling.
  const settleHistoryAutoLoadStable = useStableCallback((laidOutData: unknown) => {
    if (laidOutData === rows && historyAutoLoadRef.current.phase === "settling") {
      cancelAutoLoadSettleFrame();
      dispatchHistoryAutoLoad("layout-settled");
    }
  });
  // SCIENT-FORK:END
  // The content lane only moves or changes width with the viewport, the chat
  // width setting or the canvas insets (which resize its row frame), never with
  // streamed content; measuring per content frame would force a layout on every chunk.
  const measuredLaneWidthRef = useRef<string | null>(null);
  const observeLaneWidth = (lane: HTMLDivElement | null) => {
    laneProbeRef.current = lane;
    const frame = lane?.parentElement;
    if (!lane || !frame) return;
    return observeResize([frame, lane], () => {
      const widths = `${frame.clientWidth}:${lane.clientWidth}`;
      if (widths === measuredLaneWidthRef.current) return;
      measuredLaneWidthRef.current = widths;
      const viewportElement = lane.closest<HTMLElement>("[data-assistant-citation-viewport]");
      if (viewportElement) measureTimelineGutter(viewportElement, lane);
    });
  };
  const attachTimelineViewportElement = (viewportElement: HTMLDivElement | null) => {
    setTimelineViewportElement(viewportElement);
    if (!viewportElement) return;
    const stopObserving = observeResize(viewportElement, () => {
      measureTimelineGutter(viewportElement);
      scheduleMinimapRefresh();
    });
    return () => {
      stopObserving();
      setTimelineViewportElement(null);
    };
  };

  // Built from props after the last hook so the compiler can memoize the row context; a map
  // made before a hook would rebuild it, and re-render every row, on each streamed update.
  const pendingApprovalsByRequestId = new Map(
    pendingApprovals
      .filter(isVisiblePendingApproval)
      .map((approval) => [approval.requestId, approval]),
  );
  const sharedState: TimelineRowSharedState = {
    stale,
    pendingApprovals: pendingApprovalsByRequestId,
    respondingRequestIds,
    canOperateThread,
    onRespondToApproval,
    // SCIENT-FORK:START — quotes from an HTML preview go where the selection bar sends them.
    onCiteAssistantText:
      onCiteAssistantText && ((citation) => onCiteAssistantText(citation, undefined, "chat")),
    onAskAssistantTextInSideChat: citeInSideChat
      ? (citation) => {
          citeInSideChat(citation);
          return true;
        }
      : undefined,
    // SCIENT-FORK:END
    citationRequest: readyCitationRequest,
    onReplyToResponse,
    listRef,
    timestampFormat,
    routeThreadKey,
    threadRef: citationThreadRef,
    readAloudEnabled: readAloudSettings.provider !== "off",
    markdownCwd,
    resolvedTheme,
    workspaceRoot,
    windowsHost,
    windowsDrivePaths,
    skills,
    runs,
    activeThreadEnvironmentId,
    onRevertToTurnCount,
    // SCIENT-FORK:START — expose the fork trigger to rows via context.
    onForkAssistantMessage,
    onForkUserMessage,
    forkOriginThreadId,
    // SCIENT-FORK:END
    onRunShellCommand,
    findActive,
    onImageExpand,
    onFileOpen,
    onUseArtifactTemplate,
    onSendAppMessage,
    onAppFullscreenChange,
    onFileDownload,
    openPullRequest,
    onOpenToolDiff,
    onOpenThread,
    subagentRequests,
    renderHtmlRender,
    turnItemSource,
    workflowOpening,
    onForkFromRun,
    onToggleTurnFold,
    onToggleAttemptFold,
    onToggleWorkGroup,
    onToggleWorkEntry,
    // SCIENT-FORK:START
    onToggleSpawnRow,
    agentPanelModel: agentPanelModel ?? EMPTY_AGENT_PANEL_MODEL,
    expandedSpawnEntryIds: paintedExpandedSpawnEntryIds,
    onOpenSubagents,
    // SCIENT-FORK:END
    onCancelWorktreeSetup: onCancelWorktreeSetup ?? null,
    retryableWorkspacePreparationRunIds,
    onRetryWorkspacePreparation: onRetryWorkspacePreparation ?? null,
    onWorktreeSetupWorkLocally: onWorktreeSetupWorkLocally ?? null,
    onOpenWorktreeSetupTerminal: onOpenWorktreeSetupTerminal ?? null,
    workGroupViewState,
  };
  const compactionAwaitingRow =
    isCompacting &&
    !rows.some(
      (row) =>
        (row.kind === "context-compaction" && row.active) ||
        (row.kind === "working" && row.compacting),
    );
  const backgroundWorktreeSetup =
    worktreeSetup !== null &&
    worktreeSetup.phase === "running" &&
    worktreeSetupAgentStarted(worktreeSetup) &&
    latestRun?.startedAt != null
      ? worktreeSetup
      : null;
  // SCIENT-FORK:START — send motion (chat/timelineEntranceMotion.ts).
  const sendMotion = deriveTimelineSendMotion({
    rows,
    timelinePositioningPending,
    anchorMessageId,
    workingRowExit,
    activityInHeader: isPreparingWorktree || compactionAwaitingRow,
  });
  // SCIENT-FORK:END
  const activityState: TimelineRowActivityState = {
    isWorking,
    // SCIENT-FORK:START — send motion.
    sendMotion,
    // SCIENT-FORK:END
    isCompacting: compactionAwaitingRow,
    isRevertingCheckpoint,
    backgroundWorktreeSetup,
    awaitingUser: awaitingUser !== null,
    isPreparingWorktree,
    providerStartingLabel,
    providerStarting,
    latestRunId: latestRun?.runId ?? null,
    liveAnswerPreview:
      isWorking && toolCallVisibility === "zen" ? liveAnswerPreview(timelineEntries) : null,
  };
  // Mounted in both the empty and filled timeline so a thread's first turn
  // starts from a baseline instead of a fresh, silent region.
  const activityAnnouncer = (
    <ThreadActivityAnnouncer
      threadKey={announceTurnStatus ? listIdentityKey : null}
      status={awaitingUser ?? (isWorking ? "working" : "idle")}
      requestId={awaitingRequestId}
      runId={announcedRun?.runId ?? null}
      runStatus={announcedRun?.status ?? null}
      detailBehind={detailBehindShell}
      level={screenReaderAnnouncements}
      entries={screenReaderAnnouncements === "status" ? EMPTY_TIMELINE_ENTRIES : timelineEntries}
      workspaceRoot={workspaceRoot}
      windowsHost={windowsHost}
    />
  );
  const listHeaderLeadingContent =
    parentThreadLink === null ? (
      topFadeEnabled ? (
        TIMELINE_LIST_FADE_HEADER
      ) : (
        TIMELINE_LIST_HEADER
      )
    ) : (
      <div className="messages-timeline-row-frame">
        <div className="chat-content-lane pt-1 sm:pt-2">
          <TimelineSystemDivider
            label={
              parentThreadLink.relation?.label ??
              (parentThreadLink.sideChat
                ? gt({
                    context: "divider label; the parent thread title follows as a link",
                  })`Context from`
                : gt({
                    context: "divider label; the parent thread title follows as a link",
                  })`Subagent of`)
            }
            detail={
              parentThreadLink.environmentLabel === undefined
                ? parentThreadLink.title
                : gt`${{ title: parentThreadLink.title }} on ${{ environment: parentThreadLink.environmentLabel }}`
            }
            icon={parentThreadLink.sideChat ? MessagesSquareIcon : BotIcon}
            {...(parentThreadLink.open === undefined
              ? {}
              : {
                  actionLabel: parentThreadLink.relation?.actionLabel ?? gt`Open parent thread`,
                  onAction: parentThreadLink.open,
                })}
          />
        </div>
      </div>
    );
  const listHeader = (
    <>
      {parentThreadLink === null ? listHeaderLeadingContent : null}
      {historyControls ? <TimelineHistoryControl {...historyControls} /> : null}
      {parentThreadLink !== null ? listHeaderLeadingContent : null}
    </>
  );

  const registerTimeline = canvas?.registerTimeline;
  // SCIENT-FORK:START — the answer follow and idle end keeping (at the reading end, measured now:
  // the bookkeeping's record trails a scroll by a frame) own the view where they apply. A width
  // change is judged by where the reader was before it: a wider list clamps them to the end.
  const readingEndByWidthRef = useRef<{ width: number; atEnd: boolean } | null>(null);
  const readerAtReadingEndNow = () => {
    const list = listRef.current;
    const viewport = list?.getScrollableNode();
    if (!list || !viewport) return false;
    const previous = readingEndByWidthRef.current;
    const width = viewport.clientWidth;
    let atEnd = previous?.atEnd ?? false;
    if (!previous || previous.width === width) {
      const state = list.getState();
      const gap = readingEndGapOnScreen(state, viewport, contentInsetEndAdjustment);
      atEnd = gap !== null && gap <= readingEndAllowance(state);
    }
    readingEndByWidthRef.current = { width, atEnd };
    return atEnd;
  };
  // SCIENT-FORK:END
  const shouldPreserveReadingPosition = useStableCallback(() => {
    // SCIENT-FORK:START — measured on every call, so the width it was measured at stays current.
    const atReadingEnd = readerAtReadingEndNow();
    // SCIENT-FORK:END
    return (
      // SCIENT-FORK:START
      followingPromptId() === null &&
      !timelinePositioningPending &&
      !atReadingEnd &&
      // SCIENT-FORK:END
      !anchoredEndSpace &&
      !findActive &&
      !citationPositioning &&
      // SCIENT-FORK: a restore that just ended counts as ended (restoreRunningRef).
      !(restoringThreadPosition && (!restoreReady || restoreRunningRef.current))
    );
  });
  // Stable so the list attaches once per mount, not on every render.
  const setTimelineList = useStableCallback((list: LegendListRef | null) => {
    listRef.current = list;
    const scrollNode: HTMLElement | null = list?.getScrollableNode() ?? null;
    registerTimeline?.(scrollNode);
    setTimelineScrollNode(scrollNode);
    const viewport = scrollNode
      ? attachTimelineViewport(scrollNode, (frame) => {
          // SCIENT-FORK: a toggle inside a focused preview settles like a click in the timeline.
          settleInteraction();
          const rowId = frame.closest<HTMLElement>("[data-timeline-row-id]")?.dataset.timelineRowId;
          if (rowId && list) {
            list.cancelScroll();
            list.anchorVisibleContent({ key: rowId });
          }
        })
      : null;
    viewportRef.current = viewport;
    setAttachedViewport(viewport);
    const stopPreservingReadingPosition = scrollNode
      ? preserveReadingPosition(scrollNode, shouldPreserveReadingPosition)
      : undefined;
    const stopListeningToViewportNavigation = viewport?.subscribe((navigation) => {
      if (
        (navigation.source === "wheel" || navigation.source === "key") &&
        navigation.direction === "up" &&
        scrollNode &&
        scrollNode.scrollTop <= 1
      ) {
        dispatchHistoryAutoLoadStable("intent-up");
      }
    });
    const detachViewport = viewport ? onViewportAttach?.(viewport) : undefined;
    // SCIENT-FORK:START — the reader's own scrolling, held until it stops moving (handleScroll):
    // idle end keeping never acts on it. A held scrollbar moves the view until release.
    const stopReaderInput = viewport?.subscribe((navigation) => {
      if (navigation.source === "command") return;
      if (navigation.source === "pointer") {
        if (!navigation.onScrollbar) return;
        scrollbarHeldRef.current = true;
      }
      readerInputRef.current = true;
      stillFramesRef.current = 0;
      scheduleBookkeepingRef.current();
    });
    const ownerDocument = scrollNode?.ownerDocument;
    const releaseScrollbar = () => {
      scrollbarHeldRef.current = false;
    };
    ownerDocument?.addEventListener("pointerup", releaseScrollbar);
    ownerDocument?.addEventListener("pointercancel", releaseScrollbar);
    // Some engines end a scrollbar drag with mouseup and no pointerup.
    ownerDocument?.addEventListener("mouseup", releaseScrollbar);
    // SCIENT-FORK:END
    let contentSizeFrame: number | null = null;
    // LegendList lays rows out from layout effects; the next frame sees them settled.
    let scheduledData: unknown = null;
    const scheduleContentSizeChanged = () => {
      if (!list) return;
      const laidOutData = list.getState().data;
      if (contentSizeFrame !== null) {
        if (scheduledData === laidOutData) return;
        ownerWindow.cancelAnimationFrame(contentSizeFrame);
      }
      scheduledData = laidOutData;
      contentSizeFrame = ownerWindow.requestAnimationFrame(() => {
        contentSizeFrame = null;
        settleHistoryAutoLoadStable(scheduledData);
        // SCIENT-FORK: the per-frame reading bookkeeping replaces the end settling.
        handleScrollOnNextFrame();
      });
    };
    const stopListeningToContentSize = list
      ?.getState()
      .listen("totalSize", () => scheduleContentSizeChanged());
    const stopListeningToHeaderSize = list?.getState().listen("headerSize", (size) => {
      headerSizeRef.current = Number.isFinite(size) ? size : 0;
    });
    scheduleContentSizeChanged();
    return () => {
      stopListeningToContentSize?.();
      stopListeningToHeaderSize?.();
      stopListeningToViewportNavigation?.();
      stopPreservingReadingPosition?.();
      // SCIENT-FORK:START
      stopReaderInput?.();
      ownerDocument?.removeEventListener("pointerup", releaseScrollbar);
      ownerDocument?.removeEventListener("pointercancel", releaseScrollbar);
      ownerDocument?.removeEventListener("mouseup", releaseScrollbar);
      // SCIENT-FORK:END
      cancelAutoLoadSettleFrame();
      headerSizeRef.current = 0;
      if (contentSizeFrame !== null) ownerWindow.cancelAnimationFrame(contentSizeFrame);
      detachViewport?.();
      viewport?.dispose();
      if (viewportRef.current === viewport) viewportRef.current = null;
      setAttachedViewport((current) => (current === viewport ? null : current));
      if (minimapRefreshFrameRef.current !== null) {
        ownerWindow.cancelAnimationFrame(minimapRefreshFrameRef.current);
        minimapRefreshFrameRef.current = null;
      }
      listRef.current = null;
      registerTimeline?.(null);
      setTimelineScrollNode(null);
    };
  });

  useThreadFindPositionReader({
    threadKey: listIdentityKey,
    navigate: navigateTimeline,
    timelineViewportElement,
    findFoldRunIds,
    timelineEntries,
    latestRun,
    runningRunId,
    isWorking,
    runlessWorkActive,
    toolCallVisibility,
    foldBackgroundUpdates,
    rows,
    contentInsetEndAdjustment,
  });

  const activeFindDeferredTurnKey =
    activeFindMatch === null
      ? null
      : timelineEntries
          .flatMap((entry) => {
            if (entry.kind !== "work") return [];
            const deferredWork = entry.entry.projectedItem?.item.deferredWork;
            if (deferredWork?.deferredTurn !== true) return [];
            if (activeFindMatch.runId !== null && entry.entry.runId !== activeFindMatch.runId) {
              return [];
            }
            return [deferredWork.cursor];
          })
          .join("\n") || null;

  useThreadFindNavigation({
    // Find reveals its match only after the opening restore settles; both
    // scroll the list directly, so the restore would otherwise pull it back.
    listReady: findListReady && !restoringThreadPosition,
    historyControls,
    deferredTurnKey: activeFindDeferredTurnKey,
    entries: timelineEntries,
    container: timelineViewportElement,
    query: normalizedFindQuery,
    match: activeFindMatch,
    navigationId: findNavigationId,
    rowIndex: activeFindMatch ? rows.findIndex((row) => row.id === activeFindMatch.entryId) : -1,
    listRef,
    contentInsetEndAdjustment,
    onJump: releaseFollowAfterFindJump,
  });

  // LegendList moves rows one commit late; per-row providers prevent thread context leaks.
  const onAudioPlaybackChange = (rowId: string, event: SyntheticEvent) => {
    const audio = event.target;
    if (!(audio instanceof HTMLAudioElement)) return;
    setPlayingAudioRows((current) => {
      const playing = !audio.paused && !audio.ended;
      if (playing === current.has(audio)) return current;
      const next = new Map(current);
      if (playing) next.set(audio, rowId);
      else next.delete(audio);
      return next;
    });
  };
  const onAudioUnmount = useStableCallback((audio: HTMLAudioElement) => {
    setPlayingAudioRows((current) => {
      if (!current.has(audio)) return current;
      const next = new Map(current);
      next.delete(audio);
      return next;
    });
  });
  const gapRowsKey = gapSeamsByRow.size === 0 ? "" : JSON.stringify([...gapSeamsByRow]);
  const onLoadGap = historyControls?.onLoadGap;
  const gapControls = (rowId: string | null) =>
    onLoadGap
      ? gapSeamsByRow
          .get(rowId)
          ?.map((seam) => (
            <TimelineHistoryGap
              key={seam}
              loading={historyLoading}
              onLoad={() => onLoadGap(seam)}
            />
          ))
      : null;
  const renderItem = ({ item }: { item: MessagesTimelineRow }) => (
    <TimelineRowCtx value={sharedState}>
      {gapControls(item.id)}
      <div
        className="messages-timeline-row-frame"
        onPlayCapture={(event) => onAudioPlaybackChange(item.id, event)}
        onPauseCapture={(event) => onAudioPlaybackChange(item.id, event)}
        onEndedCapture={(event) => onAudioPlaybackChange(item.id, event)}
      >
        <div
          // An HTML preview can run wider than this lane, which stays the chat column's width.
          className={cn("chat-content-lane", item.kind !== "html-render" && "overflow-x-clip")}
          data-timeline-root="true"
        >
          <AudioPreviewUnmountContext value={onAudioUnmount}>
            <TimelineRowContent row={item} />
          </AudioPreviewUnmountContext>
        </div>
      </div>
    </TimelineRowCtx>
  );
  const listExtraData = {
    identity: listIdentityKey,
    sharedState,
    gapRowsKey,
    gapLoading: gapSeamsByRow.size > 0 && historyLoading,
  };
  const timelineListFooter = (
    <TimelineListFooter
      composerInset={anchoredEndSpace ? 0 : contentInsetEndAdjustment}
      onGrow={onFooterGrow}
      status={footerStatus}
    >
      {/* Zero-height probe inside the scroll container observes width changes without firing on streamed line wraps. */}
      <div
        className="messages-timeline-row-frame pointer-events-none h-0 overflow-hidden"
        aria-hidden="true"
      >
        <div ref={observeLaneWidth} className="chat-content-lane h-0" />
      </div>
      {gapControls(null)}
      {footer}
      {unmatchedPendingApprovals.length > 0 ? (
        <TimelineRowCtx value={sharedState}>
          <div className="messages-timeline-row-frame">
            <div className="chat-content-lane overflow-x-clip" data-timeline-root="true">
              <WorkLogBlock>
                {unmatchedPendingApprovals.map((approval) => (
                  <TimelinePendingApprovalRow key={approval.requestId} approval={approval} />
                ))}
              </WorkLogBlock>
            </div>
          </div>
        </TimelineRowCtx>
      ) : null}
    </TimelineListFooter>
  );

  if (showsEmptyState) {
    // SCIENT-FORK:START — the inner list will remount. Saves wait for its new load and
    // restore its latest receipt, so layout at offset zero cannot overwrite the receipt.
    if (readingListLoaded) {
      setReadingListLoaded(false);
      setListState({
        ...timelineListStateFor(listIdentityKey),
        findOpenAtOpening: findOpen,
        openAtLastUserMessageAtOpening: openAtLastUserMessage,
      });
      setPositionedThreadKey(null);
    }
    // A list that never reported loaded remounts too: its new opening is covered again.
    if (openingShownKey !== null) setOpeningShownKey(null);
    // SCIENT-FORK:END
    // SCIENT-FORK:START — empty views keep the shared provider and announcer mounted.
    return (
      <TooltipProvider>
        {activityAnnouncer}
        <div
          className="relative flex h-full min-h-0 items-center justify-center ps-(--chat-lane-inset-start) pe-(--chat-lane-inset-end)"
          data-timeline-loading={hideEmptyPlaceholder ? "true" : undefined}
          style={{ paddingBottom: hideEmptyPlaceholder ? undefined : emptyPlaceholderInset }}
        >
          {footerStatus === null ? null : (
            <div className="chat-composer-lane pointer-events-none absolute inset-x-0 top-0">
              {listHeaderLeadingContent}
              {footerStatus}
            </div>
          )}
          {hideEmptyPlaceholder ? null : (
            <Empty size="compact">
              <EmptyMedia variant="icon">
                <MessageSquareIcon />
              </EmptyMedia>
              <EmptyHeader>
                <EmptyTitle>
                  <T>No messages yet</T>
                </EmptyTitle>
                <EmptyDescription>
                  <T>Send a message to start the conversation.</T>
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          )}
        </div>
      </TooltipProvider>
    );
    // SCIENT-FORK:END
  }

  return (
    <TooltipProvider>
      {activityAnnouncer}
      <MarkdownFindContext value={findActive}>
        <TimelineRowActivityCtx value={activityState}>
          <TooltipScrollDismissArea
            ref={attachTimelineViewportElement}
            className="relative h-full min-h-0 @container-size"
            data-assistant-citation-viewport="true"
            data-thread-find-key={listIdentityKey}
            data-timeline-loading={loading ? "true" : undefined}
            // Scopes the find ::highlight rules in index.css to a timeline that is searching.
            data-thread-find-highlights={findActive ? "" : undefined}
            // SCIENT-FORK:START — Legend coalesces public scroll callbacks into a later frame.
            // Capture the native event now, before a same-frame thread switch can replace rows.
            onScrollCapture={(event) => {
              if (event.target === listRef.current?.getScrollableNode()) saveReadingPosition();
            }}
            // SCIENT-FORK:END
          >
            {(onCiteAssistantText || readFromHere) && citationThreadRef ? (
              <AssistantSelectionToolbar
                isWorking={isWorking}
                viewport={timelineViewportElement}
                threadRef={citationThreadRef}
                {...(onCiteAssistantText ? { onCite: onCiteAssistantText } : {})}
                {...(getShortcutContext ? { getShortcutContext } : {})}
                {...(readFromHere ? { readFromHere } : {})}
              />
            ) : null}
            <SelectedTimelineRowIdsCtx value={selectedRowIds}>
              <LegendList<MessagesTimelineRow>
                ref={setTimelineList}
                data={rows}
                extraData={listExtraData}
                keyExtractor={keyExtractor}
                getItemType={getItemType}
                renderItem={renderItem}
                estimatedItemSize={90}
                // SCIENT-FORK:START — the restore places the list (startTimelinePositionRestore):
                // Legend's opening end session would pin the end on every data change until the
                // reader scrolls, pulling a row the reader just opened to the end.
                initialScrollAtEnd={false}
                // SCIENT-FORK:END
                // Legend needs a data refresh to mount new pins without a scroll event.
                dataVersion={`${readyCitationRequest?.key ?? listIdentityKey}:${alwaysRenderKeys.join(",")}`}
                {...(alwaysRender ? { alwaysRender } : {})}
                onLoad={handleListLoad}
                {...(anchoredEndSpace ? { anchoredEndSpace } : {})}
                contentInsetEndAdjustment={anchoredEndSpace ? contentInsetEndAdjustment : 0}
                // SCIENT-FORK:START — never pins to the end: the reading follow moves the view
                // (chat/useBoundedAnswerFollow.ts). Scrolls, row sizes and header/footer
                // measurements run the same per-frame bookkeeping.
                maintainScrollAtEnd={false}
                // SCIENT-FORK:END
                // A restore owns the scroll position until it lands. Anchoring would
                // move it for the previous thread's header as the list swaps threads.
                maintainVisibleContentPosition={
                  findActive || citationPositioning || restoringThreadPosition
                    ? false
                    : maintainVisibleContentPosition
                }
                maintainScrollAtEndThreshold={1}
                // SCIENT-FORK:START
                onScroll={handleScrollOnNextFrame}
                onItemSizeChanged={handleScrollOnNextFrame}
                onMetricsChange={handleScrollOnNextFrame}
                // SCIENT-FORK:END
                // Keyboard scrolling only moves the focused element; F6 and clicks land here.
                tabIndex={-1}
                data-workspace-focus-default
                // LegendList defaults this to true and writes inline overflowX: "auto", overriding overflow-x-hidden.
                showsHorizontalScrollIndicator={false}
                className={cn(
                  "messages-timeline-scroll scrollbar-gutter-both h-full min-h-0 overflow-x-hidden overscroll-y-contain [overflow-anchor:none]",
                  topFadeEnabled && "topbar-scroll-fade",
                )}
                ListHeaderComponent={listHeader}
                ListFooterComponent={timelineListFooter}
              />
            </SelectedTimelineRowIdsCtx>
            {timelineScrollNode ? (
              <TimelineMinimap
                ref={minimapRef}
                environmentId={activeThreadEnvironmentId}
                scrollNode={timelineScrollNode}
                items={minimapItems}
                hasPersistentGutter={minimapHasPersistentGutter}
                hitStrip={minimapHitStrip}
                stripMap={minimapStripMap}
                onMarksRegroup={scheduleMinimapRefresh}
                onSelect={(item) => {
                  navigateTimeline();
                  void listRef.current?.scrollToIndex({
                    index: item.rowIndex,
                    animated: !ownerWindow.matchMedia("(prefers-reduced-motion: reduce)").matches,
                    viewOffset: TIMELINE_MINIMAP_TARGET_OFFSET,
                  });
                }}
              />
            ) : null}
            {/* SCIENT-FORK:START — covers an opening until it is positioned. */}
            {hiddenForOpening ? (
              <div
                aria-hidden
                data-timeline-opening-cover=""
                className="absolute inset-0 z-50 bg-background"
                // The wheel still reaches the timeline, so the reader can take over.
                ref={(cover) => {
                  if (!cover) return;
                  const passWheel = (event: WheelEvent) => {
                    const scrollNode = listRef.current?.getScrollableNode();
                    if (scrollNode) passCoverWheelToTimeline(event, scrollNode);
                  };
                  cover.addEventListener("wheel", passWheel, { passive: false });
                  return () => cover.removeEventListener("wheel", passWheel);
                }}
              />
            ) : null}
            {/* SCIENT-FORK:END */}
          </TooltipScrollDismissArea>
        </TimelineRowActivityCtx>
      </MarkdownFindContext>
    </TooltipProvider>
  );
});

function TimelineHistoryControl(props: MessagesTimelineHistoryControls) {
  const gt = useGT();
  const messages = useMessages();
  if (!props.hasMoreHistory && props.error === null) {
    return null;
  }
  return (
    <div className="messages-timeline-row-frame">
      <div className="chat-content-lane flex flex-col gap-1.5 pb-2">
        {props.hasMoreHistory ? (
          <TimelineHistoryDivider
            disabled={props.loading}
            aria-label={gt`Load earlier turns`}
            onClick={() => props.onLoadEarlier()}
          >
            {props.loading ? gt`Loading earlier turns…` : gt`Load earlier turns`}
          </TimelineHistoryDivider>
        ) : null}
        {props.error !== null ? (
          <p role="status" className="wrap-anywhere text-center text-muted-foreground text-xs">
            {threadErrorText(props.error, messages)}
          </p>
        ) : null}
      </div>
    </div>
  );
}

function TimelineHistoryGap({
  loading = false,
  onLoad,
}: {
  loading?: boolean;
  onLoad: () => Promise<unknown>;
}) {
  const gt = useGT();
  return (
    <div className="messages-timeline-row-frame">
      <div className="chat-content-lane pb-4">
        <TimelineHistoryDivider
          dashed
          disabled={loading}
          onClick={() => {
            void onLoad();
          }}
        >
          {loading ? gt`Loading skipped items…` : gt`Load skipped items`}
        </TimelineHistoryDivider>
      </div>
    </div>
  );
}

function TimelineHistoryDivider({
  dashed = false,
  children,
  ...props
}: {
  readonly dashed?: boolean;
  readonly children: ReactNode;
  readonly disabled: boolean;
  readonly onClick: () => void;
  readonly "aria-label"?: string;
}) {
  const rule = cn(
    "h-px flex-1",
    dashed ? "border-border/70 border-t border-dashed" : "bg-border/70",
  );
  return (
    <button
      type="button"
      {...props}
      className="flex w-full cursor-pointer items-center gap-3 py-1.5 text-muted-foreground text-xs hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-default"
    >
      <span aria-hidden="true" className={rule} />
      <span className="shrink-0">{children}</span>
      <span aria-hidden="true" className={rule} />
    </button>
  );
}

function isMessageRow(row: MessagesTimelineRow) {
  return row.kind === "message" && row.message.role !== "system";
}

// LegendList recycles a row's container once it leaves the draw buffer, which
// moves a native selection's ends onto other rows. Pin the selected rows, and the selected
// entries of an expanded tool group, which scrolls in a list of its own.
function useSelectedTimelineRowIds(viewport: HTMLElement | null) {
  const [rowIds, setRowIds] = useState<ReadonlyArray<string>>([]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to document selectionchange to track which timeline rows a native selection covers
  useEffect(() => {
    if (!viewport) return;
    // A thread pop-out shows the timeline in another window than the one running this code.
    const viewportDocument = viewport.ownerDocument;
    const update = () => {
      const selection = viewportDocument.getSelection();
      const range =
        selection && !selection.isCollapsed && selection.rangeCount > 0
          ? selection.getRangeAt(0)
          : null;
      const next: string[] = [];
      if (range?.intersectsNode(viewport)) {
        for (const row of viewport.querySelectorAll<HTMLElement>(
          "[data-timeline-row-id], [data-work-entry-id]",
        )) {
          const rowId = row.dataset.timelineRowId ?? row.dataset.workEntryId;
          if (rowId && range.intersectsNode(row)) next.push(rowId);
        }
      }
      setRowIds((current) =>
        current.length === next.length && current.every((id, i) => id === next[i]) ? current : next,
      );
    };
    viewportDocument.addEventListener("selectionchange", update);
    return () => {
      viewportDocument.removeEventListener("selectionchange", update);
      setRowIds([]);
    };
  }, [viewport]);
  return rowIds;
}

function createTimelineKeyExtractor() {
  return (item: MessagesTimelineRow) => item.id;
}

// LegendList estimates unmeasured rows from their type's average. Long messages of equal length
// can differ in height by orders of magnitude, so each gets its own type to avoid nested-update loops.
function getItemType(item: MessagesTimelineRow) {
  if (item.kind !== "message") return item.kind;
  const lengthBucket = Math.max(0, Math.floor(Math.log2(item.message.text.length / 1000)));
  return lengthBucket < 2
    ? `message:${item.message.role}:${lengthBucket}`
    : `message:${item.message.id}`;
}

const TimelineRowContent = memo(function TimelineRowContent({ row }: { row: TimelineRow }) {
  const isExpandedToolGroup = row.kind === "work" && row.isExpandedToolGroup;
  const isWorkLogEvent =
    row.kind === "event" &&
    (row.projectedItem.item.type === "subagent" ||
      row.projectedItem.item.type === "run_interrupt_result");
  const isWorkLogRow =
    row.kind === "work" ||
    row.kind === "work-live" ||
    row.kind === "work-toggle" ||
    row.kind === "thinking";
  const isExpandedToolGroupHeader =
    (row.kind === "work-toggle" || row.kind === "work-live" || row.kind === "thinking") &&
    row.expanded === true;

  return (
    <div
      className={cn(
        isWorkLogRow || isWorkLogEvent
          ? undefined
          : row.kind === "turn-fold" || row.kind === "working"
            ? "pb-1.5"
            : row.kind === "message" && row.groupedWithNext
              ? "pb-1"
              : (row.kind === "message" &&
                    row.message.role === "assistant" &&
                    // SCIENT-FORK:START — a kept answer is spaced like the final answer.
                    !row.showAssistantMeta &&
                    row.keptAnswer !== true) ||
                  // SCIENT-FORK:END
                  row.kind === "worktree-setup" ||
                  row.kind === "context-compaction" ||
                  row.kind === "event" ||
                  row.kind === "attempt-fold" ||
                  row.kind === "html-render" ||
                  row.kind === "sent-message" ||
                  row.kind === "home-widget" ||
                  row.kind === "mcp-app" ||
                  row.kind === "viewed-images"
                ? "pb-2"
                : "pb-4",
        (row.kind === "message" && row.message.role === "assistant") ||
          row.kind === "assistant-meta"
          ? "group/assistant"
          : null,
      )}
      data-timeline-row-id={row.id}
      data-timeline-row-kind={row.kind}
      data-message-id={
        row.kind === "message" || row.kind === "assistant-meta" ? row.message.id : undefined
      }
      data-message-role={row.kind === "message" ? row.message.role : undefined}
    >
      {isWorkLogRow ? (
        <WorkLogBlock
          continues={row.continuesWorkLog}
          layout={
            isExpandedToolGroup
              ? "group-content"
              : isExpandedToolGroupHeader
                ? "group-header"
                : "standalone"
          }
        >
          {row.kind === "work" ? (
            <WorkGroupSection
              anchorKey={row.id}
              groupedEntries={row.groupedEntries}
              isExpandedToolGroup={row.isExpandedToolGroup}
              displayLabel={row.displayLabel}
            />
          ) : null}
          {row.kind === "work-live" ? <LiveWorkEntryTimelineRow row={row} /> : null}
          {row.kind === "work-toggle" ? <WorkGroupToggleTimelineRow row={row} /> : null}
          {/* SCIENT-FORK:START — Thinking steps aside while the answer above it appears. */}
          {row.kind === "thinking" ? <FadingThinkingTimelineRow row={row} /> : null}
          {/* SCIENT-FORK:END */}
        </WorkLogBlock>
      ) : null}
      {row.kind === "turn-fold" ? <TurnFoldTimelineRow key={row.id} row={row} /> : null}
      {/* SCIENT-FORK:START — "Conversation forked here" (scient/fork/ForkMarkerSeparator.tsx). */}
      {row.kind === "fork-marker" ? <ForkMarkerTimelineRow row={row} /> : null}
      {/* SCIENT-FORK:END */}
      {row.kind === "attempt-fold" ? <AttemptFoldTimelineRow row={row} /> : null}
      {row.kind === "context-compaction" ? <ContextCompactionTimelineRow row={row} /> : null}
      {row.kind === "message" && row.message.role === "user" ? <UserMessageRow row={row} /> : null}
      {row.kind === "message" && row.message.role === "assistant" ? (
        <AssistantTimelineRow row={row} />
      ) : null}
      {row.kind === "assistant-meta" ? <AssistantMetaTimelineRow row={row} /> : null}
      {row.kind === "proposed-plan" ? <ProposedPlanTimelineRow row={row} /> : null}
      {row.kind === "html-render" ? <HtmlRenderTimelineRow row={row} /> : null}
      {row.kind === "sent-message" ? <SentMessageTimelineRow row={row} /> : null}
      {row.kind === "home-widget" ? <HomeWidgetTimelineRow /> : null}
      {row.kind === "viewed-images" ? <ViewedImagesTimelineRow row={row} /> : null}
      {row.kind === "mcp-app" ? <McpAppTimelineRow row={row} /> : null}
      {row.kind === "working" ? <WorkingTimelineRow row={row} /> : null}
      {row.kind === "worktree-setup" ? <WorktreeSetupTimelineRow row={row} /> : null}
      {row.kind === "event" ? <V2EventTimelineRow row={row} /> : null}
    </div>
  );
});

function WorktreeSetupTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "worktree-setup" }>;
}) {
  const ctx = use(TimelineRowCtx);
  // SCIENT-FORK:START — live activity (chat/liveActivity.tsx).
  const { sendMotion } = use(TimelineRowActivityCtx);
  // SCIENT-FORK:END
  const terminalId = row.snapshot.setupScript?.terminalId ?? null;
  const openTerminal = ctx.onOpenWorktreeSetupTerminal;
  const onOpenTerminal = openTerminal && terminalId ? () => openTerminal(terminalId) : null;
  return (
    <WorktreeSetupCard
      environmentId={ctx.activeThreadEnvironmentId}
      snapshot={row.snapshot}
      projectRoot={ctx.workspaceRoot}
      embedded={row.embedded}
      onCancel={row.embedded ? null : ctx.onCancelWorktreeSetup}
      onWorkLocally={
        !row.embedded && row.snapshot.phase === "running" ? ctx.onWorktreeSetupWorkLocally : null
      }
      onOpenTerminal={onOpenTerminal}
      // SCIENT-FORK:START — only the current activity sweeps (chat/liveActivity.tsx).
      sweep={sendMotion.currentActivityRowId === row.id}
      // SCIENT-FORK:END
    />
  );
}

function ContextCompactionTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "context-compaction" }>;
}) {
  const gt = useGT();
  // SCIENT-FORK:START — live activity (chat/liveActivity.tsx).
  const { sendMotion } = use(TimelineRowActivityCtx);
  const sweeping = row.active && sendMotion.currentActivityRowId === row.id;
  // SCIENT-FORK:END
  const label =
    row.title && row.compacted
      ? row.tokenCounts
        ? gt`${{ title: row.title }} ${{ before: row.tokenCounts.before }} → ${{ after: row.tokenCounts.after }} tokens`
        : row.title
      : row.label;
  const Icon = row.failed ? CircleAlertIcon : ScanTextIcon; // SCIENT-FORK: Scient's trace icon.
  const content = (
    <>
      {row.tokenCounts ? (
        <>
          {row.title ?? <T>Context compacted</T>}{" "}
          <span className="ms-1 text-muted-foreground text-xs tabular-nums">
            <T>
              (<Var>{row.tokenCounts.before}</Var>
              <ArrowRightIcon
                aria-hidden="true"
                className="mx-0.5 inline size-3 align-[-0.125em]"
              />
              <Var>{row.tokenCounts.after}</Var> tokens)
            </T>
          </span>
        </>
      ) : (
        label
      )}
      {row.failure ? (
        <span className="opacity-80">
          {" · "}
          <span className="select-text!">{row.failure}</span>
        </span>
      ) : null}
    </>
  );
  const renderRow = (highlighted: boolean) => (
    <WorkLogRow
      icon={
        <Icon
          aria-hidden
          className={cn(
            "block size-4 shrink-0",
            row.failed ? "stroke-2" : TRACE_ICON_STROKE, // SCIENT-FORK: trace icon weight.
            row.failed ? "text-destructive" : highlighted ? "text-foreground" : "text-icon-muted",
          )}
        />
      }
      label={
        <span className={cn(row.failed && "text-destructive", highlighted && "text-foreground")}>
          {content}
        </span>
      }
      wrapLabel
    />
  );
  return (
    <div
      role="separator"
      aria-label={row.failure ? `${label}: ${row.failure}` : label}
      className="py-1"
    >
      {/* SCIENT-FORK:START — only the current activity sweeps; its text rests lighter (chat/liveActivity.tsx). */}
      <div
        ref={sweeping ? observeLiveActivitySweep : undefined}
        className="relative w-fit max-w-full overflow-hidden"
      >
        <div className={sweeping ? "live-activity-rest" : undefined}>{renderRow(false)}</div>
        {sweeping ? <ActivityShimmerOverlay>{renderRow(true)}</ActivityShimmerOverlay> : null}
      </div>
      {/* SCIENT-FORK:END */}
    </div>
  );
}

function useDeferredWorkLoading(
  row: { expanded: boolean; deferredWorkItemIds?: ReadonlyArray<string> },
  onToggle: () => void,
) {
  const gt = useGT();
  const ctx = use(TimelineRowCtx);
  const loadWork = useAtomCommand(threadEnvironment.loadEarlierHistory, { reportFailure: false });
  const ref = parseScopedThreadKey(ctx.routeThreadKey);
  const environmentId = ref?.environmentId;
  const threadId = ref?.threadId;
  const anchorsKey = row.deferredWorkItemIds?.join("\n") ?? "";
  const [failed, setFailed] = useState(false);
  const load = () => {
    if (!anchorsKey || environmentId === undefined || threadId === undefined) return;
    void Promise.all(
      anchorsKey
        .split("\n")
        .map((workAnchorId) => loadWork({ environmentId, input: { threadId, workAnchorId } })),
    ).then((results) =>
      setFailed(
        results.some((result) => result._tag === "Failure" || result.value._tag === "error"),
      ),
    );
  };
  const loadOnExpand = useEffectEvent(load);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Restored expanded folds load their deferred server history on mount.
  useEffect(() => {
    if (row.expanded && anchorsKey && environmentId && threadId) loadOnExpand();
  }, [row.expanded, anchorsKey, environmentId, threadId]);
  const error = anchorsKey && failed ? gt`Couldn't load work. Click to retry.` : null;
  const loading = ref !== null && row.expanded && anchorsKey !== "" && !failed;
  const toggle = () => {
    setFailed(false);
    if (error && row.expanded) load();
    else onToggle();
  };

  return { loading, error, toggle };
}

function WorkHistorySkeleton() {
  const gt = useGT();
  return (
    <div role="status" aria-label={gt`Loading work history`} className="space-y-2 px-1 pb-1 pt-3">
      {[0, 1, 2].map((index) => (
        <div key={index} className="flex items-center gap-2" aria-hidden="true">
          <Skeleton className="size-3 shrink-0" />
          <Skeleton
            shape="pill"
            className={index === 0 ? "h-2.5 w-2/5" : index === 1 ? "h-2.5 w-3/5" : "h-2.5 w-1/3"}
          />
        </div>
      ))}
    </div>
  );
}

function TurnFoldTimelineRow({ row }: { row: Extract<TimelineRow, { kind: "turn-fold" }> }) {
  const ctx = use(TimelineRowCtx);
  const { loading, error, toggle } = useDeferredWorkLoading(row, () =>
    ctx.onToggleTurnFold(row.runId),
  );

  return (
    <div className="group/timeline-row border-b border-border/60 pb-2 pe-0.5 pt-1">
      <div className="relative flex items-center gap-1">
        <WorkDisclosure
          expanded={row.expanded}
          loading={loading}
          onToggle={toggle}
          agents={ctx.stale ? undefined : row.agents}
          label={error ? `${row.label} · ${error}` : row.label}
        />
        <TimelineRowTimestamp
          createdAt={row.createdAt}
          timestampFormat={ctx.timestampFormat}
          className="ms-auto"
        />
      </div>
      {loading ? <WorkHistorySkeleton /> : null}
    </div>
  );
}

function AttemptFoldTimelineRow({ row }: { row: Extract<TimelineRow, { kind: "attempt-fold" }> }) {
  const ctx = use(TimelineRowCtx);
  const { loading, error, toggle } = useDeferredWorkLoading(row, () =>
    ctx.onToggleAttemptFold(row.attemptId),
  );
  const reasonId = useId();
  const Chevron = row.expanded ? ChevronDownIcon : ChevronRightIcon;

  return (
    <div className="border-b border-border/60 pb-1 pe-0.5">
      <button
        type="button"
        aria-expanded={row.expanded}
        data-scroll-anchor-ignore
        data-superseded-attempt-id={row.attemptId}
        onClick={toggle}
        aria-busy={loading}
        aria-label={error ? undefined : row.label}
        aria-describedby={error ? undefined : reasonId}
        className="flex w-full cursor-pointer select-none flex-wrap items-center gap-x-2.5 rounded-md p-1 text-start text-sm leading-relaxed text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
      >
        <span className="flex min-w-0 items-center gap-1 wrap-anywhere">
          {row.label}
          {error ? ` · ${error}` : ""}
          <Chevron className="size-3.5 shrink-0" />
        </span>
        {error ? null : (
          <span id={reasonId} className="min-w-0 wrap-anywhere text-xs text-muted-foreground">
            <T>Cut off by a steer</T>
          </span>
        )}
      </button>
      {loading ? <WorkHistorySkeleton /> : null}
    </div>
  );
}

const EMPTY_AGENT_PANEL_MODEL = emptyAgentPanelModel();

function ForkMarkerTimelineRow({
  row,
}: {
  row: Extract<MessagesTimelineRow, { kind: "fork-marker" }>;
}) {
  const ctx = use(TimelineRowCtx);
  return (
    <ForkMarkerSeparator
      environmentId={ctx.activeThreadEnvironmentId}
      originThreadId={row.originThreadId ?? ctx.forkOriginThreadId}
    />
  );
}
