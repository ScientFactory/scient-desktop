// SCIENT-FORK: measure actual visible assistant rows and connection availability.
import {
  leaveThread,
  observeResponse,
  useConnectionTiming,
} from "../scient/analytics/responsiveness";
import {
  composerRequiresModifier,
  composerShortcutEmpty,
} from "@t3tools/client-runtime/composer-shortcut-context";
import { scientRecordingsSurface } from "~/scient/rightPanel/surfaces";
import { scratchProjectDefaultLabel } from "@t3tools/client-runtime/state/scratch-project-title";
import { useComposerCitations } from "./chat/useComposerCitations";
// SCIENT-FORK:START — consented update restarts: save barriers and restart receipts.
import { DesktopWorkspaceReadiness } from "./desktop/DesktopWorkspaceReadiness";
// SCIENT-FORK:END
// SCIENT-FORK:START — Scient Accounts: mount approvals above the composer.
import {
  ThreadAccountApprovals,
  ThreadAccountHandoffs,
  useThreadAccountHandoffs,
} from "~/scient/accounts/AccountApprovals";
// SCIENT-FORK:END
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { msg, T, useGT, useMessages, plural, part as gtPart } from "gt-react";
import { resolveThreadOrigin } from "@t3tools/client-runtime/thread-origin";
import { useThreadTitle } from "../state/threadTitles";
import { ChildThreadApprovals } from "./chat/ChildThreadApprovals";
import {
  draftRuntimeModeLimitsInstance,
  draftSupportedRuntimeModes,
} from "./chat/runtimeModeConfig";
import { workspaceAreaProps } from "../lib/workspaceFocus";
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import { readThreadProjection } from "../state/entities";
import { deriveTimelineEntriesFromVisibleTurnItemsWithState } from "../session-logic";
import { Button } from "./ui/button";
import { ChevronDownIcon } from "lucide-react";
import { useIncrementalTimelineEntries } from "../hooks/useIncrementalTimelineEntries";
import { previewEnvironment } from "../state/preview";
import { latestTurnUnfinished } from "./chat/readerScrollPolicy";
import { ThreadAnswerAcknowledgement } from "../scient/answerAttention/ThreadAnswerAcknowledgement";
import {
  useChatMarkdownSurfaceGuards,
  useChatSurfaceDepartureGuards,
} from "~/scient/fileSurfaces/useChatSurfaceSaveGuards";
import {
  selectConversationHistory,
  selectInterrupts,
  selectTruncations,
} from "~/scient/chat/threadSelections";
import { useConversationImportBanner } from "./chat/scient-import/ConversationImportBanner";
// SCIENT-FORK:START — a conversation another computer continued.
import { useCloudThreadBanner } from "../scient/cloud/CloudMovedBanner";
// SCIENT-FORK:END
import {
  selectFileCitationHref,
  selectFileCitationKey,
  useFileCitationTarget,
} from "~/scient/markdownEditor/fileCitationNavigation";
import { readTimelinePosition } from "./chat/timelineScrollAnchoring";
import { useDraftHeroMotion } from "./chat/timelineEntranceMotion";
import { isOnlySendBusy, deriveTimelineWorking } from "./chat/timelineWorkingState";
import {
  ScientChatForkDialog,
  useChatViewForkCommand,
  useClearForkCommandOnThreadChange,
  createForkConversationCommand,
  useForkLanding,
  useForkLandingReveal,
  createForkMessageCommands,
  useForkPdfContinuityPending,
  deriveForkTimelineBaseline,
} from "~/scient/fork/chatViewFork";
import type { ReadingHistoryPage } from "./chat/readerScrolling";
import { useProjectScriptAutoPreview } from "./preview/useProjectScriptAutoPreview";
import {
  useFilePresentationRequestHandlers,
  useScientRightPanelOpeners,
} from "~/scient/rightPanel/useScientRightPanelOpeners";
import { ScientRightPanelContent } from "~/scient/rightPanel/ScientRightPanelContent";
import {
  optimisticTimelineMessages,
  type OptimisticUserMessage,
} from "~/scient/threadQueue/optimisticQueuePresentation";
import { useLegacyQueueRecoveryError } from "~/scient/threadQueue/useLegacyQueueRecoveryError";
import { ContentDirectionScope } from "../scient/bidi/ContentDirectionScope";
import {
  ScientRevertDialogDiagnostics,
  describeUnrestorableRevertFiles,
  findFileHistoryIssue,
} from "../scient/chat/ScientRevertDialogDiagnostics";
import { scientFilePanelProps } from "../scient/fileSurfaces/scientFilePanelProps";
import { useMissedRunCompletion } from "../scient/chat/useMissedRunCompletion";
import { deriveAgentPanelModel } from "../scient/chat/useAgentPanelModel";
import { ThreadHtmlPreviewTheme, ThreadOpenRecorder } from "../scient/chat/ThreadOpenRecorder";
import { tokenLimitBannerItems, deriveTokenLimitNotice } from "../scient/chat/tokenLimitNotice";
import { resolveStaleDraftDefaultModelSelection } from "../lib/chatThreadActions";

import { useQueuedRunEdit } from "./chat/useQueuedRunEdit";
import { resolveThreadWorkspaceRoot } from "./ChatView.logic";
import { useStopGeneration } from "../scient/chat/useStopGeneration";
import { useEffectiveActiveProviderSkills } from "../scient/skills/useEffectiveActiveProviderSkills";
import {
  useCloseComputeOwnedSurfaces,
  useComputeSessionCommands,
} from "~/scient/compute/useComputeOwnedSurfaces";
import {
  ScientComputeFigureFollower,
  getOpenStaticArtifacts,
} from "~/scient/compute/chatComputeFigureFollower";

import {
  isThreadEnvironmentLocked,
  resolveDraftHeroState,
  resolveThreadErrorBanner,
  resolveUsageLimitContinueWith,
} from "./ChatView.logic";
import { queuedRunEditBlockedReason } from "@t3tools/client-runtime/queued-run-edit";
import { WorkspaceFileDropOverlay } from "./chat/TimelineOverlays";
import { usePasteToFocusComposer } from "./chat/usePasteToFocusComposer";
import { useFocusComposerOnThreadOpen } from "./chat/useFocusComposerOnThreadOpen";
import {
  announcedRun,
  isDetailBehindShell,
} from "@t3tools/client-runtime/state/thread-activity-announcement";
import {
  deriveAvailableRevertTurnCounts,
  presentThreadShellFromProjection,
} from "./ChatView.logic";
import { usePullRequestDraftThread } from "./chat/usePullRequestDraftThread";
import { usePullRequestLinking } from "../hooks/usePullRequestLinking";
import { environmentFileUploadLimit } from "./chat/composerAttachmentFiles";
import { useComposerSelection } from "./chat/useComposerSelection";
import { useComposerFocus } from "./chat/useComposerFocus";
import { useProjectCloneBanner } from "./chat/useProjectCloneBanner";
import { useAttachmentPreviewHandoff } from "./chat/useAttachmentPreviewHandoff";
import {
  applyOptimisticUserMessagesAction,
  createOptimisticBlobPreviews,
  emptyOptimisticUserMessages,
  reconcileOptimisticUserMessages,
} from "./chat/optimisticUserMessages";
import { useTimelineRewind } from "./chat/useTimelineRewind";
import { useThreadLifecycle } from "./chat/useThreadLifecycle";
import { useRightPanelActions } from "./chat/useRightPanelActions";
import { type TerminalLaunchContext, useChatTerminalActions } from "./chat/useChatTerminalActions";
import { useComposerSend } from "./chat/useComposerSend";
import { useComposerResume } from "./chat/useComposerResume";
import { ThreadFind, ThreadFindCanvas } from "./chat/ThreadFindProvider";
import { closeThreadFindIn, openThreadFind, useThreadFindOpen } from "./chat/threadFindStore";
import { THREAD_FIND_BAR_RESERVED_HEIGHT } from "./chat/ThreadFindBar";
import { useUsageLimitRecoveryBannerItem } from "./chat/UsageLimitRecoveryBanner";
import { recallCheckoutIsRepo, rememberCheckoutIsRepo } from "./ChatView.logic";
import { useLogicalProjectEnvironments } from "../hooks/useLogicalProjectEnvironments";
import { useAddProjectTargets } from "../hooks/useAddProjectTargets";
import { useStableCallback } from "../hooks/useStableCallback";
import { useProjectScriptEditing } from "./chat/useProjectScriptEditing";

import {
  filterNonRolledBackSubagentShells,
  hasAnyThreadSubagents,
  partitionProjectionSubagents,
} from "@t3tools/client-runtime/state/thread-subagents";
import {
  deriveProactiveSubagentsKey,
  hasActiveFamilySubagents,
} from "./chat/threadSubagentsPanel.logic";
import { subagentRequest } from "@t3tools/client-runtime/state/threads";
import { usePendingThreadRequests } from "./chat/usePendingThreadRequests";
import { createWorktreeWhileTyping } from "@t3tools/client-runtime/state/vcs";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import { resolveWorktreeRepositorySelection } from "@t3tools/client-runtime/state/thread-repositories";
import { visibleThreadPullRequests } from "@t3tools/shared/threadPullRequests";
import type { UsageLimitSourceSnapshots } from "@t3tools/contracts/providerUsageLimits";
import { feedbackBannerItem } from "./chat/ComposerFeedback";
import { freshSessionBannerItem } from "./chat/ComposerFreshSession";
// SCIENT-FORK:START — plugin hooks notice when switching agents.
import { useHookSwitchBannerItem } from "../scient/extensions/HookSwitchNotice";
// SCIENT-FORK:END
import { heldComposerSendBannerItem } from "./chat/ComposerHeldSendBanner";
import { armFreshSession, disarmFreshSession, useFreshSessionArmed } from "./chat/freshSessionArms";
import {
  cancelHeldComposerSend,
  countPreparingComposerImages,
  invalidatePendingSubmit,
  useComposerSendHeld,
} from "./chat/preparingComposerImages";
import { useUsageLimitsPanel } from "./chat/useUsageLimitsPanel";
import { useWorktreeSetup } from "./chat/useWorktreeSetup";
import { useChatShortcuts } from "./chat/useChatShortcuts";
import { threadCanStartHandoff } from "@t3tools/client-runtime/state/peerLinks";
import { canMoveThreadWorkspaceAtom } from "../state/threadWorkspace";
import { MissingWorkspaceWarning } from "./chat/ThreadWorkspaceDialog";
import { ChatBannerLane } from "./chat/ChatBannerLane";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import {
  AuthOrchestrationOperateScope,
  AuthSourceControlWriteScope,
  AuthPreviewOperateScope,
  AuthTerminalOperateScope,
} from "@t3tools/contracts/auth";
import {
  missingWorkspacePath,
  WORKSPACE_MISSING_ERROR_CODE,
} from "@t3tools/contracts/orchestrationV2";
import type { AssistantCitation } from "@t3tools/contracts/assistantCitations";
import type { ChatFileAttachment } from "@t3tools/contracts/chatAttachment";
import { type EnvironmentId, MessageId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { PreviewAnnotationPayload } from "@t3tools/contracts/ipc";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ThreadContextRecord } from "@t3tools/contracts/composerContext";
import { ProviderInteractionMode, RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { resolveIdleCompaction } from "@t3tools/contracts/settings";

import {
  canResumeThread,
  deriveProviderExtensionStatuses,
  deriveReportedModelSelection,
  formatModelSelectionEffort,
  makeBackgroundWorkTurnItemsSelector,
  presentProviderStarting,
  pendingProviderStartup,
  limitRecoveryOwnsSnooze,
  threadLimitNoticeResetAt,
} from "@t3tools/client-runtime/state/thread-execution";
import {
  resolveWorkflowOpening,
  workflowOpeningParentThreadId,
} from "@t3tools/client-runtime/state/subagentRuntime";
import {
  getUserQueuedThreadRuns,
  threadCanSteer,
  threadSupportsProviderHandoff,
} from "@t3tools/client-runtime/state/thread-workflows";
import { canContinueConversation, resolvePendingHandoff } from "@t3tools/client-runtime/handoff";
import { HandoffRow } from "./chat/V2LifecycleRow";
import {
  codexFeedbackMessage,
  isCompleteTurnItemRow,
  resolveThreadSyncPhase,
  shouldShowLoadEarlierControl,
  type CodexFeedbackSubmission,
  resolveLatestForkTarget,
} from "@t3tools/client-runtime/state/threads";
import {
  parseScopedThreadKey,
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import { formatModelSlugName, resolveSelectableModel } from "@t3tools/shared/model";
import { projectScriptCwd, resolveProjectScripts } from "@t3tools/shared/projectScripts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
// SCIENT-FORK: skills turned off for the thread leave its menus and messages.
import { applyThreadToolOverrides } from "@t3tools/shared/agentTools";
import { orchestrationV2WorktreePending } from "@t3tools/shared/orchestrationV2ThreadError";
import { resolveTerminalSessionLabel } from "@t3tools/shared/terminalLabelsCopy";
import { useAtomValue } from "@effect/atom-react";
import {
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type SetStateAction,
  lazy,
  Suspense,
  use,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { BackgroundThreadContext } from "./chat/backgroundThread";

import { useLocation, useNavigate } from "@tanstack/react-router";
import {
  assistantCitationFromLocation,
  selectAssistantCitationHref,
  selectAssistantCitationKey,
  useSideChatCitationReveal,
} from "../lib/assistantCitationNavigation";
import type { AssistantCitationSourceAnchor } from "~/lib/assistantTextSelection";
import { useStore } from "zustand";
import { shallow } from "zustand/vanilla/shallow";
import { useShallow } from "zustand/react/shallow";
import {
  isAtomCommandInterrupted,
  mapAtomCommandResult,
  runAtomCommand,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { isElectron } from "../env";
import { useActiveThreadRef } from "../hooks/useActiveThreadRef";
import {
  deriveTimelineEntriesFromVisibleTurnItems,
  derivePhase,
  deriveActiveWorkStartedAt,
  deriveCanInterruptRunningThread,
  findLatestTaskList,
  isLatestRunSettled,
  type TimelineEntry,
} from "../session-logic";
import { type LegendListRef } from "@legendapp/list/react";

import { DEFAULT_INTERACTION_MODE, type ChatMessage } from "../types";
import { isCommandPaletteOpen } from "../commandPaletteBus";
import { useTheme } from "../hooks/useTheme";
import { copyActiveReference } from "../lib/copyThreadReference";
import { subscribeSnapShotComposerFocus } from "../lib/desktopSnapShot";
import { useMediaQuery } from "../hooks/useMediaQuery";
import { MIN_PREVIEW_SPLIT_WIDTH } from "../hooks/usePreviewPanelInlineSize";
import { FileMetadataThreadProvider } from "../hooks/FileMetadataThreadProvider";
import { useRightPanelSheetLayout } from "../hooks/useRightPanelSheetLayout";
import { PopoverCreateHandle } from "./ui/popover";
import {
  selectThreadPanelOpen,
  selectThreadRightPanelState,
  withoutConversationSurfaces,
  useRightPanelStore,
  type RightPanelSurface,
} from "../rightPanelStore";
import { isPreviewSupportedInRuntime } from "../previewStateStore";
// SCIENT-FORK:START
import { useBrowserHistoryProjectLink } from "~/scient/browser/useBrowserHistoryProjectLink";
import { renameFileTab, useRightPanelTabHistory } from "~/scient/rightPanel/tabHistory";
import { ThreadPanelFilesLayout } from "~/scient/rightPanel/PanelFilesColumn";
import {
  openPodcastCollection,
  startThreadPodcast,
  type PodcastStart,
} from "~/scient/podcast/threadPodcastDraft";
import { OpenPodcastContext } from "~/scient/podcast/podcastEntryPoint";
import { usePanelTabShortcuts } from "~/scient/rightPanel/usePanelTabShortcuts";
import { PanelTabNewWindowProvider } from "~/scient/multiWindow/PanelTabNewWindowItem";
import { ThreadTasksBar } from "~/scient/threadTasks/ThreadTasksBar";
// SCIENT-FORK:END
import { ThreadPreviewMiniPlayerHost } from "./preview/ThreadPreviewMiniPlayerHost";
import { useThreadPreviewCanvasSource } from "./preview/threadPreviewMiniPlayerState";
import {
  createChatCanvasStore,
  resolveChatCanvasModel,
  selectCanvasMeasurements,
} from "./chat/canvasStore";
import { usePreviewSession } from "./preview/usePreviewSession";

import {
  selectThreadPreviewMiniPlayer,
  usePreviewMiniPlayerStore,
} from "../previewMiniPlayerStore";
import { threadPullRequestPanelTarget } from "./pullRequest/pullRequestDetail.logic";

import { LinkPullRequestDialogHost } from "./pullRequest/LinkPullRequestDialog";
import { GuestPendingMessages } from "./chat/GuestShareControls";
import {
  ThreadHandoffFollower,
  threadHandoffSendBlockReason,
  useThreadHandoffBannerItem,
} from "./chat/ThreadHandoffBanner";
import { BranchToolbar, type BranchToolbarHandle } from "./BranchToolbar";
import { ComposerContextPermissions } from "./ComposerContextPermissions";
import { makeWorkspaceFileDropHandlers } from "./chat/workspaceFileDrop";
import { isEditableFocused } from "../lib/editableFocus";
import { backgroundVoiceInput, hasPresentedActiveVoiceInput } from "../speech/voiceInputSession";
import { DEFAULT_RESOLVED_KEYBINDINGS, isMacPlatform } from "@t3tools/shared/keybindings";
import { effectiveShortcutsForCommand, shortcutLabelForCommand } from "../keybindings";
import { cn } from "~/lib/utils";
import { COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS } from "~/workspaceTitlebar";
import { toastManager } from "./ui/toast";
import { projectScriptIdFromCommand } from "~/projectScripts";
import { newMessageId } from "~/lib/utils";
import { isInSideChatPane, type SideChatParentPanel } from "~/lib/sideChatPane";
import { useOwnerWindow } from "~/lib/ownerWindow";
import {
  lockSelectionDuringTimelineDrag,
  TIMELINE_SELECTION_DRAG_LOCK_CLASS,
} from "~/lib/timelineSelectionDragLock";
import { useThreadPopoutStore } from "~/threadPopoutStore";
import {
  NO_PROVIDER_MODEL_SELECTION,
  providerInstanceEntriesFor,
  resolveProjectDefaultProviderModelSelection,
  shouldShowInstanceBadge,
} from "../providerInstances";
import {
  useClientSettings,
  useClientSettingsHydrated,
  useEnvironmentSettings,
} from "../hooks/useSettings";
import { useDeadlinePassed, useNowAfter } from "../hooks/useDeadline";
// SCIENT-FORK:START
import { useNowMinute } from "../hooks/useNowMinute";
import { useDraftModelResolution } from "~/scient/chat/useDraftModelResolution";
import { resolveAppModelSelectionForInstance } from "../modelSelection";
// SCIENT-FORK:END
import { usePanelAnimationSettings, usePanelPresence } from "../panelAnimations";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { useWorktreeRepositoryChoices } from "../hooks/useWorktreeRepositoryChoices";
import { useRememberedWorktreeRepositories } from "../worktreeRepositoryChoiceStore";
import { useActiveCopyReferenceReader } from "../hooks/useActiveCopyReferenceTarget";
import { isPreviewFocused } from "../lib/previewFocus";
import { getTerminalFocusOwner } from "../lib/terminalFocus";
import { draftModelSelectionApplies, threadHasStarted } from "../lib/chatThreadActions";
import { readNewThreadProjectRef } from "../lib/newThreadProject";
import {
  deriveLogicalProjectKeyFromSettings,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import {
  isSameFileDropTarget,
  useSidebarPendingFileDropStore,
} from "../sidebarPendingFileDropStore";
import {
  composerDraftHasNonPromptContent,
  // SCIENT-FORK: a typed draft holds compaction.
  composerDraftHasUserContent,
  type ComposerFileAttachment,
  type ComposerImageAttachment,
  type DraftThreadEnvMode,
  composerTargetKey,
  useComposerDraftStore,
  DraftId,
} from "../composerDraftStore";
import { type TerminalContextDraft } from "../lib/terminalContext";
import { collectInlineContextIds } from "@t3tools/client-runtime/composer-editor/inline-context-references";
import { selectThreadTerminalUiState, useTerminalUiStateStore } from "../terminalUiStateStore";
import { useKnownTerminalSessions, useThreadRunningTerminalIds } from "../state/terminalSessions";
import { useEnvironmentQuery, useEnvironmentQueryRefresh } from "../state/query";
import { filesystemEnvironment } from "../state/filesystem";

import { useEnvironmentScope } from "~/state/session";
import {
  primaryServerKeybindingsAtom,
  providersIgnoringCheckedAtAtom,
  serverEnvironment,
} from "../state/server";
import { holdBrowserTraceUploads } from "../state/browserTraceUpload";
import { hostEnvironmentIdAtom } from "../state/primaryEnvironment";
import { FORK_UNAVAILABLE } from "@t3tools/client-runtime/state/composer-dispatch";
import { environmentThreadDetails, threadEnvironment } from "../state/threads";
import {
  resolveProviderMentionSkillsForCwd,
  resolveProvidersForCwd,
  // SCIENT-FORK: Scient's skill list decides when the retained mentions stand in.
  resolveProviderSkillsForCwd,
} from "@t3tools/client-runtime/providerSkills";
import { vcsEnvironment } from "../state/vcs";
import {
  type EnvironmentPresentation,
  useEnvironmentLabel,
  useEnvironmentProvidersIgnoringCheckedAt,
  useEnvironments,
  usePrimaryEnvironment,
} from "../state/environments";
import {
  resolveThreadDetailRef,
  useEnvironmentSupportsServerBrowser,
  useProject,
  useThreadUpdatedAt,
  useThreadLastVisitedAt,
  useQuietThreadVisibleTurnItems,
  useThreadError,
  useThreadStatus,
  useThreadHistory,
  useDescendantSubagentShells,
  useSubagentChildShellsComplete,
  useQuietThreadShell,
  useQuietThreadShellSelector,
  useReopenedRemoteTasks,
  useThreadCheckpointSummaries,
} from "../state/entities";
import { useEnvironmentShellHasSnapshot } from "../state/shell";
import { ChatComposer, type ChatComposerHandle } from "./chat/ChatComposer";
import {
  buildComposerPromptHistoryEntries,
  type ComposerPromptHistory,
} from "./chat/composerPromptHistory";
import { ProjectStartCards } from "~/scient/onboarding/ProjectStartCards";
import { isTriagePrompt } from "@t3tools/shared/triagePrompt";
import { DraftHeroHeadline } from "./chat/DraftHeroHeadline";
import { ExpandedImageDialogHost, openExpandedImagePreview } from "./chat/ExpandedImageDialog";
import { pendingDraftWork } from "./chat/pendingDraftWork";
import {
  BranchRestoreConfirmHost,
  DeviceSetupDialogHost,
  openBranchRestoreConfirm,
  PullRequestThreadDialogHost,
  RevertConfirmHost,
} from "./chat/ChatOverlayHosts";
import type { AssistantCitationRequest } from "./chat/AssistantCitationSource";
import { useCitedHistory } from "./chat/citationProcedure";
import type {
  MessagesTimelineHistoryControls,
  TimelineTurnNavigation,
} from "./chat/MessagesTimeline";
import { ThreadTimeline } from "./chat/ThreadTimeline";
import { NativeChildWorkDialog } from "./chat/NativeChildWorkDialog";
import { ProviderSubagentBar } from "./chat/ProviderSubagentBar";
import { getTriggerDisplayModelName } from "./chat/providerIconUtils";
import { resolveScrollToEndClearance } from "./composerFooterLayout";
import { ChatHeader } from "./chat/ChatHeader";
import { useSideChat } from "./chat/useSideChat";
import {
  SideChatCitationContext,
  useCiteInSideChat,
  type CitationDestination,
} from "../scient/chat/sideChatCitation";
import { sideThreadComposer, sideThreadKindOf } from "@t3tools/client-runtime/side-thread";
import { useOpenSurfaceInMainView } from "../hooks/useOpenSurfaceInMainView";
import { useRemoteOpenState } from "~/remoteOpen";
import { shouldShowOpenInPicker } from "./chat/OpenInPicker.logic";
import { useOpenFavoriteEditorShortcut } from "./chat/OpenInPickerShortcut";
import {
  PanelLayoutControls,
  type PanelLayoutControlsProps,
  RightPanelMaximizeControl,
  ThreadPanelHeaderControl,
  WorkspaceTitlebarControls,
} from "./chat/PanelLayoutControls";
import type { ExpandedImagePreview } from "./chat/ExpandedImagePreview";

import { NoActiveThreadState } from "./NoActiveThreadState";
import {
  offersWorkspaceModes,
  resolveEffectiveEnvMode,
  resolveLocalCheckoutBranchMismatch,
  shouldShowComposerContextStrip,
  shouldShowEnvironmentIndicator,
} from "./BranchToolbar.logic";
import {
  getProviderStatusDismissalKey,
  shouldShowProviderStatusBanner,
  useProviderStatusBannerDismissed,
} from "./chat/ProviderStatusBanner";
import {
  getThreadErrorBannerKey,
  isThreadErrorBannerDismissedForSession,
  shouldShowThreadErrorBanner,
} from "./chat/ThreadErrorBanner";
import { QueuedRunsControl, type QueuedRunsControlHandle } from "./chat/QueuedRunsControl";
import { useThreadLinkedPullRequest } from "./pullRequest/useThreadLinkedPullRequest";
import { useProactivePanels } from "../hooks/useProactivePanels";

import { useRightPanelSurfaceClose } from "../hooks/useRightPanelSurfaceClose";
import { ComposerBannerStack, type ComposerBannerStackItem } from "./chat/ComposerBannerStack";
import { modelFallbackBannerItem } from "./chat/ComposerUsageLimits";
import { ComposerSurface } from "./chat/ComposerSurface";
import { hasAvailableCompactionProvider } from "./chat/compaction.logic";
import {
  deriveLatestContextWindowSnapshot,
  hasDismissedResumeCompaction,
  keptProviderTurns,
  latestProviderTurnTokenUsage,
  resumeCompactionAvailableAtMs,
} from "@t3tools/client-runtime/state/context-window";
import { MOBILE_DRAFT_HEADLINE_VIEW_TRANSITION_NAME } from "./chat/draftHeroTransition";
import {
  buildLocalDraftThread,
  deriveCommittedServerUserMessageIds,
  // SCIENT-FORK: Scient's timeline working row has its own deriveTimelineWorking.
  deriveTimelineWorking as derivePhaseWorking,
  dismissBranchMismatchForSession,
  shouldRenderPreviewMiniPlayer,
  deriveLockedProvider,
  resolveFileAttachmentUrl,
  resolveComposerProviderSelection,
  resolveThreadMetadataUpdateForNextTurn,
  resolveSendEnvMode,
  startNewThreadForProject,
  shouldRefocusComposerOnWindowFocus,
  hasCompactableConversation,
} from "./ChatView.logic";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useComposerHandleContext } from "../composerHandleContext";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { assetEnvironment } from "../state/assets";
import {
  readEnvironmentScope,
  readPreparedConnection,
  usePreparedConnection,
} from "../state/session";
import { useAtomCommand } from "../state/use-atom-command";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { useAtomQueryRunner } from "../state/use-atom-query-runner";
import { observeResize } from "~/lib/observeResize";

import { ChatTerminalDrawers } from "./chat/ChatTerminalDrawers";
import { RightPanelTerminalReconciler } from "./PersistentThreadTerminals";
import { ChatRightPanel } from "./chat/ChatRightPanel";
import type { RightPanelTabsHandle } from "./RightPanelTabs";
import { pastedSecretReferenceFiles } from "@t3tools/client-runtime/secret-request";
import { useDraftEnvironmentRouting } from "./chat/useDraftEnvironmentRouting";
import { branchMismatchBannerItem, extensionStatusBannerItem } from "./chat/ThreadActivityBanners";
import { ThreadNow, ThreadSyncStatus } from "./chat/ThreadNow";
import { threadRuntimeIsActive, type ThreadStructure } from "@t3tools/client-runtime/state/shell";
import { resolveUnstartedThreadModelSelection } from "@t3tools/client-runtime/state/unstarted-thread-model";
import { useDelayedStatus } from "../hooks/useDelayedStatus";
import { useReadingFollow } from "./chat/useReadingFollow";
import { useQueuedRunsInView } from "./chat/queuedRunsInView";
import { useCodexCliNotice } from "./chat/useCodexCliNotice";
import {
  type EnvironmentUnavailableState,
  useSystemComposerBanners,
} from "./chat/useSystemComposerBanners";
import { useDraftHeroLayoutTransition } from "./chat/useDraftHeroLayoutTransition";
import { useLocalDispatchState } from "./chat/useLocalDispatchState";
import { draftFanoutSelectionsAtom, draftSendState } from "./chat/chatViewSend";
import {
  isCompactCommandMessage,
  type LocalThreadErrorEntry,
  makeThreadErrorSetter,
} from "./ChatView.logic";
import {
  ThreadDetailsPanelHost,
  ThreadFilePreviewDialogHost,
  ThreadRightPanelSurfaceContent,
  ThreadWorkspaceMutationIdProvider,
} from "./chat/ThreadWorkspaceReaders";
import {
  runStateSelector,
  selectCompactionRows,
  selectConversationRows,
  selectHasDeferredTurnWork,
  selectPendingBackgroundTasks,
  selectPendingHandoffSource,
  selectPendingRequests,
  selectRowCounts,
  selectStopRequestedRunIds,
  selectThreadStartCheckpointInFullHistory,
  selectThreadStartCheckpointInPagedHistory,
} from "./chat/threadSelections";
import { shellPendingBackgroundTasks } from "@t3tools/client-runtime/state/thread-execution";
import { hasPendingMergeBack } from "@t3tools/client-runtime/state/thread-workflows";
import { PendingMergeBackRow } from "./chat/V2LifecycleRow";
import { backgroundWorkHoldsCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import { useThreadChatGitStatus, useWorkspaceVisit } from "../hooks/useWorkspaceRevision";
import {
  useThreadOutline,
  useThreadNodes,
  useThreadStructureValue,
  useQuietThreadVisibleTurnItemsValue,
} from "../state/entities";

const EMPTY_PROVIDERS: ServerProvider[] = [];
const ACTIVE_RUN_STATUSES: ReadonlySet<string> = new Set([
  "preparing",
  "queued",
  "starting",
  "running",
  "waiting",
]);
const EMPTY_PROVIDER_MODELS: ServerProvider["models"] = [];
const EMPTY_USAGE_LIMIT_SOURCES: UsageLimitSourceSnapshots = [];
import {
  codexArtifactTemplatePromptToAppend,
  type CodexArtifactTemplate,
} from "@t3tools/shared/codexArtifactTemplates";

const EMPTY_FEEDBACK_SUBMISSIONS: ReadonlyArray<CodexFeedbackSubmission> = [];
const EMPTY_RUNS: ThreadStructure["runs"] = [];
const EMPTY_AUTO_UPDATE_ENVIRONMENTS: ReadonlyArray<EnvironmentPresentation> = [];
const EMPTY_COMPOSER_BANNER_ITEMS: ReadonlyArray<ComposerBannerStackItem> = [];
const EMPTY_THREAD_CONTEXTS: ReadonlyArray<ThreadContextRecord> = [];

const EMPTY_PENDING_FILE_SURFACE_IDS: ReadonlySet<string> = new Set();

type ChatViewProps =
  | {
      environmentId: EnvironmentId;
      threadId: ThreadId;
      onDiffPanelOpen?: () => void;
      reserveTitleBarControlInset?: boolean;
      forceExpandedMobileComposer?: boolean;
      /** A side chat in its parent's right panel; the parent keeps the keyboard and workspace UI. */
      embedded?: SideChatParentPanel;
      routeKind: "server";
      draftId?: never;
    }
  | {
      environmentId: EnvironmentId;
      threadId: ThreadId;
      onDiffPanelOpen?: () => void;
      reserveTitleBarControlInset?: boolean;
      forceExpandedMobileComposer?: boolean;
      embedded?: never;
      routeKind: "draft";
      draftId: DraftId;
    };

const DismissedFallbackWindowSchema = Schema.NullOr(Schema.String);

const ThreadPodcastPanel = lazy(() =>
  import("~/scient/podcast/ThreadPodcastPanel").then((module) => ({
    default: module.ThreadPodcastPanel,
  })),
);

// SCIENT-FORK: a cached banner callback must not capture ChatView's render scope.
function incrementDismissTick(setTick: (update: (tick: number) => number) => void) {
  return () => setTick((tick) => tick + 1);
}

const ignoreComposerFocus = () => {};

function useRouteGuardedSave<Id, Result>(
  save: (id: Id, run: () => void) => Result,
  currentRoute: { readonly current: string | null },
  route: string | null,
) {
  return useStableCallback((id: Id, run: () => void) =>
    save(id, () => {
      if (currentRoute.current === route) run();
    }),
  );
}

// Fork commands may outlive a render; their reader must not retain its scope.
function createLiveTimelineEntriesReader(
  routeThreadDetailRef: ScopedThreadRef | null,
  timelineEntries: ReturnType<typeof useIncrementalTimelineEntries>,
  timelineEntriesInput: Omit<
    Parameters<typeof deriveTimelineEntriesFromVisibleTurnItemsWithState>[0],
    "visibleTurnItems"
  >,
) {
  return () => {
    if (!routeThreadDetailRef) return timelineEntries;
    const live = readThreadProjection(routeThreadDetailRef)?.projection;
    if (!live) return timelineEntries;
    return deriveTimelineEntriesFromVisibleTurnItemsWithState({
      ...timelineEntriesInput,
      visibleTurnItems: live.visibleTurnItems,
      attempts: live.attempts,
      nodes: live.nodes,
      plans: live.plans,
    }).entries;
  };
}

function createPromptHistoryReader(input: {
  readonly threadRef: ScopedThreadRef | null;
  readonly entries: ReadonlyArray<TimelineEntry>;
  readonly renderedRows: ReturnType<typeof selectConversationRows>;
}) {
  const { threadRef, entries, renderedRows } = input;
  return (): ComposerPromptHistory => {
    const history =
      threadRef && appAtomRegistry.get(environmentThreadDetails.historyAtom(threadRef));
    const rows =
      threadRef &&
      appAtomRegistry.get(
        environmentThreadDetails.quietVisibleTurnItemsValueAtom(threadRef, selectConversationRows),
      );
    // A completed page can reach the store before React commits its timeline entries.
    const currentEntries =
      rows === null || rows === renderedRows
        ? entries
        : deriveTimelineEntriesFromVisibleTurnItems({
            visibleTurnItems: rows,
            optimisticMessages: [],
            anchoredMessages: entries.flatMap((entry) =>
              entry.kind === "message" && entry.projectedItem === undefined ? [entry.message] : [],
            ),
          });
    // Recall stops at the newest gap until it has loaded the prompts inside it.
    const gap = history?.gaps?.at(-1);
    const cursor = gap?.cursor ?? (history?.hasMoreHistory ? history.historyCursor : null);
    return {
      entries: buildComposerPromptHistoryEntries(
        currentEntries.flatMap((entry) =>
          entry.kind === "message" &&
          (gap === undefined ||
            entry.projectedItem === undefined ||
            entry.projectedItem.item.ordinal >= gap.ordinal)
            ? [entry.message]
            : [],
        ),
      ),
      earlier:
        threadRef && cursor !== null
          ? {
              cursor,
              load: async () => {
                await runAtomCommand(
                  appAtomRegistry,
                  threadEnvironment.loadEarlierHistory,
                  {
                    environmentId: threadRef.environmentId,
                    input: {
                      threadId: threadRef.threadId,
                      ...(gap === undefined ? {} : { gapSeamItemId: gap.seamItemId }),
                    },
                  },
                  { reportFailure: false },
                );
              },
            }
          : null,
    };
  };
}

const selectShellWorktreePath = (shell: EnvironmentThreadShell | null) =>
  shell?.worktreePath ?? null;

function ChatViewContent(props: ChatViewProps) {
  const gt = useGT();
  const messages = useMessages();
  const {
    environmentId,
    threadId,
    routeKind,
    onDiffPanelOpen,
    reserveTitleBarControlInset = true,
    forceExpandedMobileComposer = false,
    embedded: parentPanel,
  } = props;
  const embedded = parentPanel !== undefined;
  const view = useOwnerWindow();
  // A thread pop-out draws the whole workspace in its own window. It is pinned to its thread:
  // only the main window's chat follows the app's route and takes app-wide actions.
  const poppedOut = !embedded && view !== window;
  const panelHostWorktreePath = useQuietThreadShellSelector(
    parentPanel?.hostRef ?? null,
    selectShellWorktreePath,
  );
  const canOperateThread = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canOperateTerminal = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const draftId = routeKind === "draft" ? props.draftId : null;
  const handleNewThread = useNewThreadHandler();
  const routeThreadRef = scopeThreadRef(environmentId, threadId);
  const routeThreadKey = scopedThreadKey(routeThreadRef);
  const currentRouteThreadKeyRef = useRef<string | null>(routeThreadKey);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes the committed route thread key to a ref that async handlers check before applying results
  useLayoutEffect(() => {
    currentRouteThreadKeyRef.current = routeThreadKey;
    return () => {
      leaveThread(routeThreadKey);
      currentRouteThreadKeyRef.current = null;
    };
  }, [routeThreadKey]);
  const updateThreadMetadata = useOrchestrationCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });
  const canWriteSourceControl = useEnvironmentScope(environmentId, AuthSourceControlWriteScope);
  const setThreadRuntimeMode = useOrchestrationCommand(threadEnvironment.setRuntimeMode, {
    reportFailure: false,
  });
  const setThreadInteractionMode = useOrchestrationCommand(threadEnvironment.setInteractionMode, {
    reportFailure: false,
  });
  const startThreadTurn = useOrchestrationCommand(threadEnvironment.startTurn, {
    reportFailure: false,
  });
  const createAttachmentAssetUrl = useAtomQueryRunner(assetEnvironment.createUrl, {
    reportFailure: false,
    refresh: true,
  });
  const interruptThreadTurn = useOrchestrationCommand(threadEnvironment.interruptTurn, {
    reportFailure: false,
  });
  const loadEarlierThreadHistory = useAtomCommand(threadEnvironment.loadEarlierHistory, {
    label: "load earlier thread history",
    reportFailure: false,
  });
  // SCIENT-FORK:START — compute session commands used when compute-owned tabs close.
  const computeSessionCommands = useComputeSessionCommands();
  // SCIENT-FORK:END
  const { environments } = useEnvironments();
  const providersByEnvironment = useEnvironmentProvidersIgnoringCheckedAt();
  const primaryEnvironment = usePrimaryEnvironment();
  const environmentById = new Map(
    environments.map((environment) => [environment.environmentId, environment]),
  );
  const baseComposerDraftTarget: ScopedThreadRef | DraftId =
    routeKind === "server" ? routeThreadRef : props.draftId;
  const draftThread = useComposerDraftStore((store) =>
    routeKind === "server"
      ? store.getDraftSessionByRef(routeThreadRef)
      : draftId
        ? store.getDraftSession(draftId)
        : null,
  );
  const serverThreadShell = useQuietThreadShell(routeThreadRef);
  const routeThreadDetailRef = resolveThreadDetailRef(routeThreadRef, {
    shellExists: serverThreadShell !== null,
    waitForShell: draftThread !== null,
  });
  const serverThreadProjection = useThreadOutline(routeThreadDetailRef);
  const serverProjection = serverThreadProjection?.projection ?? null;
  // Only the shell-less fallback needs these; with a shell, the shell carries them.
  const fallbackDetailRef = serverThreadShell === null ? routeThreadDetailRef : null;
  const fallbackUpdatedAt = useThreadUpdatedAt(fallbackDetailRef);
  const fallbackLastVisitedAt = useThreadLastVisitedAt(fallbackDetailRef);
  const hasServerThread =
    serverThreadShell !== null || (serverProjection !== null && fallbackUpdatedAt !== null);
  const activityProviders = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  const serverRunState = useThreadStructureValue(
    routeThreadDetailRef,
    runStateSelector(hasServerThread ? activityProviders : undefined),
  );
  const fallbackRowCounts = useThreadStructureValue(fallbackDetailRef, selectRowCounts);
  const serverThread =
    serverThreadShell !== null ||
    serverProjection === null ||
    fallbackUpdatedAt === null ||
    serverRunState === null ||
    fallbackRowCounts === null
      ? serverThreadShell
      : presentThreadShellFromProjection(environmentId, threadId, serverProjection, {
          updatedAt: fallbackUpdatedAt,
          lastVisitedAt: fallbackLastVisitedAt,
          latestRun: serverRunState.latestRun,
          runtime: serverRunState.runtime,
          ...fallbackRowCounts,
        });
  const serverPendingRequests = useThreadStructureValue(
    routeThreadDetailRef,
    selectPendingRequests,
  );
  const promptRef = useRef("");
  const localComposerRef = useRef<ChatComposerHandle | null>(null);
  const composerRef = useComposerHandleContext() ?? localComposerRef;
  const queuedRunEdit = useQueuedRunEdit({
    environmentId,
    routeThreadRef,
    currentRouteThreadKeyRef,
    threadDraftTarget: baseComposerDraftTarget,
    activeThreadId: serverThread !== null || draftThread !== null ? threadId : null,
    serverProjection,
    openQuestionCount: serverPendingRequests?.userInputs.length ?? 0,
    promptRef,
    composerRef,
  });
  const composerDraftTarget = queuedRunEdit.draftTarget;
  const reportedModelSelection = serverProjection
    ? deriveReportedModelSelection(serverProjection)
    : null;
  const threadStatus = useThreadStatus(routeThreadDetailRef);
  const threadSyncError = useThreadError(routeThreadDetailRef);
  const threadSyncPhase = resolveThreadSyncPhase({
    detailExists: serverProjection !== null,
    shellExists: serverThread !== null,
    status: threadStatus,
    hasError: threadSyncError !== null,
  });
  const syncingPrimaryThread =
    environmentId === primaryEnvironment?.environmentId &&
    threadSyncError === null &&
    (threadSyncPhase === "loading" || threadSyncPhase === "syncing");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep telemetry off the link while this view catches up.
  useEffect(
    () => (syncingPrimaryThread ? holdBrowserTraceUploads() : undefined),
    [syncingPrimaryThread],
  );
  const threadLoadError =
    threadSyncPhase === "failed" && serverProjection === null ? threadSyncError : null;
  // After a failed load the detail is still missing, and a send would treat the thread as empty.
  const threadDetailLoading = threadSyncPhase === "loading" || threadLoadError !== null;
  // Held back briefly, so a quick sync does not flash a status line at the end of the timeline.
  // SCIENT-FORK:START — while cached messages show, catching up is announced only after 2s;
  // an empty thread's "Loading messages..." keeps the short delay.
  const delayedThreadLoading = useDelayedStatus(
    routeThreadKey,
    threadSyncPhase === "loading" ? threadSyncPhase : null,
  );
  const delayedThreadSyncing = useDelayedStatus(
    routeThreadKey,
    threadSyncPhase === "syncing" ? threadSyncPhase : null,
    2_000,
  );
  const delayedThreadSyncPhase = delayedThreadLoading ?? delayedThreadSyncing;
  // SCIENT-FORK:END
  const activeProviderThread = serverProjection?.providerThreads.find(
    (thread) => thread.id === serverProjection.thread.activeProviderThreadId,
  );
  const activeThreadLiveTokenUsage = latestProviderTurnTokenUsage(
    serverProjection ? keptProviderTurns(serverProjection) : [],
    serverProjection,
    activeProviderThread,
  );
  const serverConversationRows = useQuietThreadVisibleTurnItemsValue(
    routeThreadDetailRef,
    selectConversationRows,
  );
  const serverCompactionRows = useQuietThreadVisibleTurnItemsValue(
    routeThreadDetailRef,
    selectCompactionRows,
  );
  const serverThreadHistory = useThreadHistory(routeThreadDetailRef);
  const loadOldestTimelineHistory = (signal: AbortSignal) => {
    if (routeThreadDetailRef === null) return;
    return loadEarlierThreadHistory(
      {
        environmentId: routeThreadDetailRef.environmentId,
        input: { threadId: routeThreadDetailRef.threadId, throughStart: true },
      },
      { signal },
    );
  };
  const hasDeferredTurnWork = useQuietThreadVisibleTurnItemsValue(
    routeThreadDetailRef,
    selectHasDeferredTurnWork,
  );
  const threadHistoryControls = (() => {
    const historyGaps = serverThreadHistory.gaps ?? [];
    if (
      routeThreadDetailRef === null ||
      (!shouldShowLoadEarlierControl(serverThreadHistory) &&
        historyGaps.length === 0 &&
        !hasDeferredTurnWork)
    ) {
      return undefined;
    }
    return {
      hasMoreHistory: serverThreadHistory.hasMoreHistory,
      loading: serverThreadHistory.loading,
      error: serverThreadHistory.error,
      gaps: historyGaps,
      onLoadEarlier: (throughEntryId, runId) => {
        void loadEarlierThreadHistory({
          environmentId: routeThreadDetailRef.environmentId,
          input: {
            threadId: routeThreadDetailRef.threadId,
            // This timeline draws gaps, so a target far back loads as the page around it.
            ...(throughEntryId === undefined ? {} : { throughEntryId, detach: true }),
            ...(runId === undefined ? {} : { runId }),
          },
        });
      },
      onLoadGap: (gapSeamItemId) =>
        loadEarlierThreadHistory({
          environmentId: routeThreadDetailRef.environmentId,
          input: { threadId: routeThreadDetailRef.threadId, gapSeamItemId },
        }),
    };
  })() as MessagesTimelineHistoryControls | undefined;
  // SCIENT-FORK:START — older pages for the reading-position restore.
  const loadEarlierTurns = ((): ReadingHistoryPage | null => {
    if (routeThreadDetailRef === null || !shouldShowLoadEarlierControl(serverThreadHistory)) {
      return null;
    }
    return {
      loading: serverThreadHistory.loading,
      cursor: serverThreadHistory.historyCursor,
      onLoadEarlier: () => {
        void loadEarlierThreadHistory({
          environmentId: routeThreadDetailRef.environmentId,
          input: { threadId: routeThreadDetailRef.threadId },
        });
      },
    };
  })();
  // SCIENT-FORK:END
  const committedServerMessageIds = deriveCommittedServerUserMessageIds(serverConversationRows);
  // Queued messages have no turn item until starting, so cancellation must retire their optimistic rows
  // separately.
  const serverAcknowledgedUserMessageIds = (() => {
    const ids = new Set(committedServerMessageIds);
    for (const message of serverProjection?.messages ?? []) {
      if (message.role === "user") ids.add(message.id);
    }
    return ids;
  })();
  const settings = useEnvironmentSettings(environmentId);
  const clientSettingsHydrated = useClientSettingsHydrated();
  const timestampFormat = settings.timestampFormat;
  const navigate = useNavigate();
  // Selects a quote link's location only: any other navigation would render the outgoing
  // thread once more before the route's params change.
  const routeCitationHref = useLocation({ select: selectAssistantCitationHref });
  const routeCitationKey = useLocation({ select: selectAssistantCitationKey });
  // A pop-out's quote is its own: the URL belongs to the main window.
  const popoutCitation = useThreadPopoutStore((state) =>
    poppedOut ? state.citations[routeThreadKey] : undefined,
  );
  const routeCitation =
    routeCitationHref === null ? null : assistantCitationFromLocation(routeCitationHref);
  const locationCitation = poppedOut ? (popoutCitation?.citation ?? null) : routeCitation;
  const citationActivation = poppedOut
    ? (popoutCitation?.activation ?? "")
    : (routeCitationKey ?? routeCitationHref ?? "");
  // SCIENT-FORK:START — file, PDF, Compute and Office citation links select their own location.
  const fileCitationHref = useLocation({ select: selectFileCitationHref });
  const fileCitationKey = useLocation({ select: selectFileCitationKey });
  const citationLocation = poppedOut
    ? { href: popoutCitation?.documentHref ?? "", key: popoutCitation?.activation }
    : { href: fileCitationHref ?? "", key: fileCitationKey ?? undefined };
  // SCIENT-FORK:END
  const citationRequest = (
    locationCitation &&
    locationCitation.environmentId === environmentId &&
    locationCitation.threadId === threadId
      ? { citation: locationCitation, key: citationActivation }
      : null
  ) as AssistantCitationRequest | null;
  useSideChatCitationReveal(
    embedded || poppedOut ? null : routeThreadRef,
    locationCitation,
    citationActivation,
  );
  const citationHistory = useCitedHistory(citationRequest);
  const { resolvedTheme } = useTheme();
  const composerRuntimeMode = useComposerDraftStore(
    (store) => store.getComposerDraft(composerDraftTarget)?.runtimeMode ?? null,
  );
  const composerActiveProvider = useComposerDraftStore(
    (store) => store.getComposerDraft(composerDraftTarget)?.activeProvider ?? null,
  );
  const composerModelSelectionExplicit = useComposerDraftStore(
    (store) => store.getComposerDraft(composerDraftTarget)?.modelSelectionExplicit === true,
  );
  const composerSelectedModelSelection = useComposerDraftStore((store) => {
    const draft = store.getComposerDraft(composerDraftTarget);
    return draft?.activeProvider
      ? (draft.modelSelectionByProvider[draft.activeProvider] ?? null)
      : null;
  });
  const setComposerDraftModelSelection = useComposerDraftStore((store) => store.setModelSelection);
  const setComposerDraftPrompt = useComposerDraftStore((store) => store.setPrompt);
  const setDraftThreadContext = useComposerDraftStore((store) => store.setDraftThreadContext);
  const composerImagesRef = useRef<ComposerImageAttachment[]>([]);
  const composerFilesRef = useRef<ComposerFileAttachment[]>([]);
  const composerTerminalContextsRef = useRef<TerminalContextDraft[]>([]);
  const branchToolbarRef = useRef<BranchToolbarHandle>(null);
  const { citeAssistantText, replyToResponseStable } = useComposerCitations(composerRef);
  const [isWorkspaceFileDragActive, setIsWorkspaceFileDragActive] = useState(false);
  const [optimisticBlobPreviews] = useState(createOptimisticBlobPreviews);
  const [heldOptimisticUserMessages, setHeldOptimisticUserMessages] = useState(() =>
    emptyOptimisticUserMessages(threadId),
  );
  // Acknowledged messages leave the timeline in the same render the server's copy enters it.
  const optimisticState = reconcileOptimisticUserMessages(
    heldOptimisticUserMessages,
    threadId,
    serverAcknowledgedUserMessageIds,
  );
  if (optimisticState !== heldOptimisticUserMessages) {
    // Idempotent, and a discarded render only delays revocation to the thread's end.
    optimisticBlobPreviews.handOff(optimisticState);
    setHeldOptimisticUserMessages(optimisticState);
  }
  // SCIENT-FORK: queue-admission previews ride along on the optimistic messages.
  const optimisticUserMessages: OptimisticUserMessage[] = optimisticState.messages;
  const setOptimisticUserMessages = (action: SetStateAction<ChatMessage[]>) =>
    setHeldOptimisticUserMessages((state) =>
      applyOptimisticUserMessagesAction(state, threadId, action),
    );
  // Draft ids survive promotion and expire on navigation, keeping the pending resend scoped correctly.
  const [workLocallyResendDraftId, setWorkLocallyResendDraftId] = useState<DraftId | null>(null);
  const [feedbackSubmissionsByThreadKey, setFeedbackSubmissionsByThreadKey] = useState<
    Record<string, ReadonlyArray<CodexFeedbackSubmission>>
  >({});
  const feedbackSubmissions =
    feedbackSubmissionsByThreadKey[routeThreadKey] ?? EMPTY_FEEDBACK_SUBMISSIONS;
  const feedbackUploading = feedbackSubmissions.some(
    (submission) => submission.status === "uploading",
  );
  const [localDraftErrorsByDraftId, setLocalDraftErrorsByDraftId] = useState<
    Record<string, LocalThreadErrorEntry>
  >({});
  const [localServerErrorsByThreadKey, setLocalServerErrorsByThreadKey] = useState<
    Record<string, LocalThreadErrorEntry>
  >({});
  const isRevertingCheckpoint = useComposerDraftStore((store) =>
    store.rewindingThreadKeys.has(routeThreadKey),
  );

  const workspaceFileDragRouteKey = `${routeThreadKey}:${draftId ?? ""}`;
  const [workspaceFileDragRoute, setWorkspaceFileDragRoute] = useState(workspaceFileDragRouteKey);
  if (workspaceFileDragRoute !== workspaceFileDragRouteKey) {
    setWorkspaceFileDragRoute(workspaceFileDragRouteKey);
    setIsWorkspaceFileDragActive(false);
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window dragend listener that clears the workspace file drag state
  useEffect(() => {
    if (!isWorkspaceFileDragActive) return;
    const clearWorkspaceFileDrag = () => setIsWorkspaceFileDragActive(false);
    view.addEventListener("dragend", clearWorkspaceFileDrag);
    return () => view.removeEventListener("dragend", clearWorkspaceFileDrag);
  }, [isWorkspaceFileDragActive, view]);
  const prefersPlanSidebarSheet = useRightPanelSheetLayout();
  const isMobileViewport = useMediaQuery("max-sm");
  // Focusing the composer without a tap raises the on-screen keyboard on touch devices.
  const isCoarsePointer = useMediaQuery({ pointer: "coarse" });
  const [workspaceLayoutElement, setWorkspaceLayoutElement] = useState<HTMLDivElement | null>(null);
  const threadPanelPopoverAnchorRef = useRef<HTMLElement | null>(null);
  const [terminalUiLaunchContext, setTerminalUiLaunchContext] =
    useState<TerminalLaunchContext | null>(null);
  // Overrides chosen before a server thread's first turn; they belong to that thread only.
  const [pendingServerThreadEnvModeEntry, setPendingServerThreadEnvModeEntry] = useState<{
    readonly threadId: ThreadId;
    readonly mode: DraftThreadEnvMode;
  } | null>(null);
  const [pendingServerThreadBranchEntry, setPendingServerThreadBranchEntry] = useState<{
    readonly threadId: ThreadId;
    readonly branch: string | null;
  } | null>(null);
  const [
    pendingServerThreadStartFromOriginByThreadId,
    setPendingServerThreadStartFromOriginByThreadId,
  ] = useState<Record<string, boolean>>({});
  const legendListRef = useRef<LegendListRef | null>(null);
  const conversationArea = workspaceAreaProps("conversation", 1, gt`Conversation`);
  const [composerOverlayElement, setComposerOverlayElement] = useState<HTMLDivElement | null>(null);
  const [composerTimelineInset, setComposerTimelineInset] = useState(0);
  const composerTimelineInsetRef = useRef(0);
  const [composerReservedHeight, setComposerReservedHeight] = useState(0);
  const composerReservedHeightRef = useRef(0);
  const composerExpandedHeightRef = useRef(0);
  const [scrollToEndClearance, setScrollToEndClearance] = useState(0);
  const fanoutSelectionsAtom = draftFanoutSelectionsAtom(routeThreadKey);
  const { sendInFlight: sendInFlightRef } = draftSendState(routeThreadKey);
  const multipleModelSelections = useAtomValue(fanoutSelectionsAtom);
  const setMultipleModelSelections = (
    selections: SetStateAction<ReadonlyArray<ModelSelection> | null>,
  ) => {
    appAtomRegistry.update(fanoutSelectionsAtom, (current) =>
      typeof selections === "function" ? selections(current) : selections,
    );
  };
  const setMultipleModelSelectionsStable = useStableCallback(setMultipleModelSelections);
  const feedbackUploadsInFlightRef = useRef(new Set<string>());

  const terminalUiState = useTerminalUiStateStore((state) =>
    selectThreadTerminalUiState(state.terminalUiStateByThreadKey, routeThreadRef),
  );

  const fallbackDraftProjectRef = draftThread?.projectId
    ? scopeProjectRef(draftThread.environmentId, draftThread.projectId)
    : null;
  const fallbackDraftProject = useProject(fallbackDraftProjectRef);
  const localDraftError = serverThread
    ? null
    : ((draftId ? localDraftErrorsByDraftId[draftId]?.message : null) ?? null);
  const localServerError = localServerErrorsByThreadKey[routeThreadKey]?.message ?? null;

  const promotedDraftError =
    serverThread && draftId ? localDraftErrorsByDraftId[draftId] : undefined;
  if (promotedDraftError !== undefined && draftId) {
    const remainingDraftErrors = { ...localDraftErrorsByDraftId };
    delete remainingDraftErrors[draftId];
    setLocalDraftErrorsByDraftId(remainingDraftErrors);
    const currentEntry = localServerErrorsByThreadKey[routeThreadKey];
    if (
      currentEntry === undefined ||
      (currentEntry.at <= promotedDraftError.at &&
        currentEntry.message !== promotedDraftError.message)
    ) {
      setLocalServerErrorsByThreadKey({
        ...localServerErrorsByThreadKey,
        [routeThreadKey]: promotedDraftError,
      });
    }
  }
  const draftProviders = draftThread
    ? (providersByEnvironment.get(draftThread.environmentId) ?? EMPTY_PROVIDERS)
    : EMPTY_PROVIDERS;
  // SCIENT-FORK:START — Scient's start-model rules (scient/chat/useDraftModelResolution.ts).
  const { draftDefaultModelSelection, draftImplicitDefaultModelSelection, draftFallback } =
    useDraftModelResolution({
      draftThread,
      project: fallbackDraftProject,
      providers: draftProviders,
      settings,
      composerSelection: composerSelectedModelSelection,
      composerSelectionExplicit: composerModelSelectionExplicit,
    });
  // SCIENT-FORK:END
  const localDraftThread = draftThread
    ? buildLocalDraftThread(
        threadId,
        draftThread,
        (draftFallback ? draftFallback.selection : draftDefaultModelSelection) ??
          NO_PROVIDER_MODEL_SELECTION,
        messages,
      )
    : undefined;
  // Promotion is data-driven: the draft route keeps rendering while the
  // server thread (same pre-allocated ref) starts, so live state must not
  // depend on which route is mounted.
  // The quiet projection above also supplies the shell-less archived-route fallback.
  const activeServerThread = serverThread;
  const isServerThread = activeServerThread !== null;
  const serverThreadProviders = serverThread
    ? (providersByEnvironment.get(serverThread.environmentId) ?? [])
    : [];
  const serverThreadModelSelection = serverThread
    ? resolveUnstartedThreadModelSelection(serverThread, serverThreadProviders, () =>
        resolveProjectDefaultProviderModelSelection(
          serverThreadProviders.filter((provider) => provider.installed),
          settings,
          serverThread.projectId,
        ),
      )
    : null;
  const activeThread =
    serverThread && serverThreadModelSelection
      ? serverThreadModelSelection === serverThread.modelSelection
        ? serverThread
        : { ...serverThread, modelSelection: serverThreadModelSelection }
      : localDraftThread;
  // SCIENT-FORK:START — Scient Accounts: sign-ins waiting for the user scroll with the conversation.
  const accountHandoffs = useThreadAccountHandoffs(
    activeThread?.environmentId ?? null,
    activeThread?.id ?? null,
  );
  // SCIENT-FORK:END
  const serverLatestRun = serverRunState?.latestRun ?? null;
  const serverActivityRun = serverRunState?.activityRun ?? null;
  const serverRuntime = serverRunState?.runtime ?? null;
  const runlessWorkStartedAt = serverRunState?.runlessWorkStartedAt ?? null;
  const providerSubagentStatus = serverRunState?.providerSubagentStatus ?? null;
  const sideThreadKind = serverThread === null ? null : sideThreadKindOf(serverThread.source);
  const isProviderSubagent =
    sideThreadKind !== null && sideThreadComposer(sideThreadKind) === "read-only";
  const supportsProviderSwitchingViaHandoff = threadSupportsProviderHandoff(serverProjection);
  // SCIENT-FORK:START — an archived route's detail stands in for its missing shell.
  const activeLatestRun = serverLatestRun ?? activeThread?.latestRun ?? null;
  const activeActivityRun = serverActivityRun ?? activeThread?.latestRun ?? null;
  const activeRuntime = serverRuntime ?? activeThread?.runtime ?? null;
  // SCIENT-FORK:END
  const activeRunningTurnId = activeRuntime?.activeRunId ?? null;
  // SCIENT-FORK:START — recover a run ending the open chat missed.
  useMissedRunCompletion({
    environmentId,
    threadId,
    openRunId: threadStatus === "live" ? activeRunningTurnId : null,
    runs: serverProjection?.runs ?? [],
    shell: serverThreadShell,
  });
  // SCIENT-FORK:END
  const hasHeldQueuedRuns =
    isServerThread &&
    serverProjection?.runs.some((run) => run.status === "queued" && run.queueHeld === true) ===
      true;
  const resumableRunId = isServerThread ? (serverRunState?.resumableRunId ?? null) : null;
  const canResume =
    serverProjection !== null &&
    canResumeThread(serverProjection, resumableRunId, hasHeldQueuedRuns);
  // Workflow threads open with a script; their replacement plan lives on the parent's coordinator row.
  const workflowOpeningParentId =
    serverProjection === null
      ? null
      : workflowOpeningParentThreadId({
          thread: serverProjection.thread,
          messages: serverProjection.messages,
        });
  const workflowOpeningParentProjection = useThreadOutline(
    workflowOpeningParentId === null
      ? null
      : scopeThreadRef(environmentId, workflowOpeningParentId),
  );
  const workflowOpening =
    serverProjection === null || workflowOpeningParentId === null
      ? null
      : resolveWorkflowOpening(
          {
            thread: serverProjection.thread,
            messages: serverProjection.messages,
            parentSubagents: workflowOpeningParentProjection?.projection.subagents ?? null,
          },
          messages,
        );
  const delegatedFrom = activeThread?.delegatedFrom ?? null;
  const origin = activeThread
    ? resolveThreadOrigin(
        {
          lineage: activeThread.lineage,
          forkedFrom: activeThread.forkedFrom,
          delegatedFrom,
          workflowRun: activeThread.workflowRun,
          launchedFrom: serverProjection?.thread.launchedFrom ?? null,
        },
        environmentId,
      )
    : null;
  const originRef = origin === null || origin.kind === "workflow" ? null : origin.ref;
  const originTitle = useThreadTitle(originRef, environmentId);
  // Named beside the thread when it is on another machine.
  const originEnvironmentId =
    delegatedFrom?.environmentId ??
    (originRef !== null && originRef.environmentId !== environmentId
      ? originRef.environmentId
      : null);
  const originEnvironmentLabel = useEnvironmentLabel(originEnvironmentId);
  const hasProjectWorkspace = activeThread?.projectId != null;
  // SCIENT-FORK:START — fork dialog target, preview and command state.
  const forkCommand = useChatViewForkCommand({
    activeThread,
    navigate,
    serverConfigs: new Map(
      environments.flatMap((environment) =>
        environment.serverConfig
          ? [[environment.environmentId, environment.serverConfig] as const]
          : [],
      ),
    ),
  });
  const { isForkingThread, setForkCommandTarget } = forkCommand;
  // SCIENT-FORK:END
  const { threadError, sessionDismissal: threadErrorSessionDismissal } = resolveThreadErrorBanner({
    isServerThread,
    localServerError,
    localDraftError,
    runtimeError: serverRuntime?.lastError ?? null,
    runtimeErrorSource: serverRuntime?.lastErrorSource ?? null,
  });
  const threadErrorBannerKey =
    threadErrorSessionDismissal === null
      ? null
      : getThreadErrorBannerKey(
          routeThreadKey,
          threadErrorSessionDismissal.error,
          threadErrorSessionDismissal.source,
        );
  const visibleThreadError = shouldShowThreadErrorBanner(
    routeThreadKey,
    threadError,
    isThreadErrorBannerDismissedForSession(threadErrorBannerKey),
  )
    ? threadError
    : null;
  // SCIENT-FORK:START — a token-limit stop shows a composer notice, not the error banner.
  const truncations = useThreadStructureValue(routeThreadDetailRef, selectTruncations);
  const { isTokenLimitError, tokenLimitNoticeKey, hasTokenLimitNotice } = deriveTokenLimitNotice({
    routeThreadKey,
    visibleThreadError,
    threadErrorBannerKey,
    turnItems: truncations,
    latestRunId: activeLatestRun?.runId,
    runtimeStatus: activeRuntime?.status,
  });
  // SCIENT-FORK:END
  const [, setThreadErrorBannerDismissTick] = useState(0);
  const threadErrorIsServerRuntimeError =
    localServerError === null && visibleThreadError === serverRuntime?.lastError;
  const defaultRuntimeMode = resolveProjectSettings(settings, activeThread?.projectId ?? null)
    .settings.defaultRuntimeMode;
  const runtimeMode =
    composerRuntimeMode ??
    (isServerThread ? activeThread?.runtimeMode : undefined) ??
    defaultRuntimeMode;
  const isLocalDraftThread = !isServerThread && localDraftThread !== undefined;
  const canCheckoutPullRequestIntoThread = canWriteSourceControl && isLocalDraftThread;
  const activeThreadId = activeThread?.id ?? null;
  // Turn items can lag projection hydration; keep the environment locked through that gap.
  const activeMessageCount = isServerThread
    ? Math.max(committedServerMessageIds.size, serverProjection?.messages.length ?? 0)
    : 0;
  const { hasConversationMessages, hasVisibleRows, inheritedAssistantMessageId } =
    useThreadStructureValue(
      isServerThread ? routeThreadDetailRef : null,
      selectConversationHistory,
    );
  const activeThreadEnvironmentId = activeThread?.environmentId ?? null;
  // SCIENT-FORK:START — a fork target belongs to the thread it was opened on.
  useClearForkCommandOnThreadChange(
    setForkCommandTarget,
    activeThreadId,
    activeThreadEnvironmentId,
  );
  // SCIENT-FORK:END
  const runningTerminalIds = useThreadRunningTerminalIds({
    environmentId: activeThread?.environmentId ?? null,
    threadId: activeThreadId,
  });
  const activeThreadKnownSessionsRaw = useKnownTerminalSessions({
    environmentId: activeThread?.environmentId ?? null,
    threadId: activeThreadId,
  });
  const activeThreadKnownSessions = (() => {
    if (activeThreadId === null || activeThreadKnownSessionsRaw === null) {
      return [];
    }
    return activeThreadKnownSessionsRaw.filter(
      (session) => session.target.threadId === activeThreadId,
    );
  })();
  const activeServerOrderedTerminalIds = activeThreadKnownSessions.map(
    (session) => session.target.terminalId,
  );
  const activeTerminalLabelsById = (() => {
    const labels = new Map<string, string>();
    for (const session of activeThreadKnownSessions) {
      labels.set(
        session.target.terminalId,
        resolveTerminalSessionLabel(session.target.terminalId, session.state.summary, messages),
      );
    }
    return labels;
  })();
  const activeThreadRef = useActiveThreadRef(activeThread);
  const activeThreadKey = activeThreadRef ? scopedThreadKey(activeThreadRef) : null;
  const activeEnvironmentServerBrowser = useEnvironmentSupportsServerBrowser(
    activeThreadRef?.environmentId ?? null,
  );
  const browserAvailable = isPreviewSupportedInRuntime() || activeEnvironmentServerBrowser;
  const activeThreadShell = serverThread;
  const limitRecoveryRun =
    serverRuntime?.status === "failed" && serverRuntime.lastErrorClass === "usage_limit"
      ? (activeThreadShell?.latestRun ?? null)
      : null;
  const snoozedUntilMs = activeThreadShell?.snoozedUntil
    ? Date.parse(activeThreadShell.snoozedUntil)
    : null;
  const limitRecoveryNowMs = useNowAfter(snoozedUntilMs);
  const limitRecoveryResetAt =
    limitRecoveryRun === null || activeThreadShell === null
      ? null
      : threadLimitNoticeResetAt(activeThreadShell, limitRecoveryNowMs);
  // The recovery banner offers Wake now for a snooze it set.
  const limitRecoveryHoldsSnooze = limitRecoveryOwnsSnooze({
    runId: limitRecoveryRun?.runId,
    resetAt: limitRecoveryResetAt,
    recovery: activeThreadShell?.limitRecovery,
    snoozedUntil: activeThreadShell?.snoozedUntil,
  });
  const timelineThreadError =
    limitRecoveryRun !== null && visibleThreadError === serverRuntime?.lastError
      ? null
      : visibleThreadError;

  // SCIENT-FORK:START — a saved reading position's anchor survives a reload or a thread switch.
  const [timelineAnchor, setTimelineAnchor] = useState<{
    readonly threadKey: string | null;
    readonly messageId: MessageId | null;
  }>({
    threadKey: activeThreadKey,
    messageId:
      (readTimelinePosition(routeThreadKey)?.anchorMessageId as MessageId | undefined) ?? null,
  });
  if (timelineAnchor.threadKey !== activeThreadKey) {
    setTimelineAnchor({
      threadKey: activeThreadKey,
      messageId:
        (readTimelinePosition(routeThreadKey)?.anchorMessageId as MessageId | undefined) ?? null,
    });
  }
  // SCIENT-FORK:END
  const timelineAnchorMessageId = timelineAnchor.messageId;
  // SCIENT-FORK:START — only reader actions or unused anchors release reserved room, never run settlement.
  // The reading end is unfinished-turn content or the latest answer; its last three lines may be hidden.
  // SCIENT-FORK:END
  const storedRightPanelState = useRightPanelStore((state) =>
    selectThreadRightPanelState(state.byThreadKey, activeThreadRef),
  );
  const rightPanelState = poppedOut
    ? withoutConversationSurfaces(storedRightPanelState)
    : storedRightPanelState;
  const activeRightPanelSurface = rightPanelState.isOpen
    ? (rightPanelState.surfaces.find((surface) => surface.id === rightPanelState.activeSurfaceId) ??
      null)
    : null;
  const diffOpen = activeRightPanelSurface?.kind === "diff";
  // SCIENT-FORK:START — a recording panel opens as a sheet unless the split fits.
  const recordingPanelActive =
    activeRightPanelSurface?.kind === "scient" && activeRightPanelSurface.module === "recording";
  const [recordingSplitFits, setRecordingSplitFits] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the workspace can resize when the sidebar changes even if the viewport does not.
  useLayoutEffect(() => {
    if (!recordingPanelActive || !workspaceLayoutElement) return;
    const measure = () => {
      setRecordingSplitFits(workspaceLayoutElement.clientWidth >= MIN_PREVIEW_SPLIT_WIDTH);
    };
    measure();
    return observeResize(workspaceLayoutElement, measure);
  }, [recordingPanelActive, workspaceLayoutElement]);
  const shouldUsePlanSidebarSheet =
    rightPanelState.maximized !== true &&
    (recordingPanelActive ? !recordingSplitFits : prefersPlanSidebarSheet);
  const openPreview = useAtomCommand(previewEnvironment.open, { reportFailure: false });
  // SCIENT-FORK:END
  const activePreviewMiniPlayer = usePreviewMiniPlayerStore((state) =>
    selectThreadPreviewMiniPlayer(state.byThreadKey, activeThreadRef),
  );
  // SCIENT-FORK:START — static figures open in the panel or the floating preview.
  const openStaticArtifacts = getOpenStaticArtifacts(
    rightPanelState.surfaces,
    activePreviewMiniPlayer,
  );
  // SCIENT-FORK:END
  const panelTerminalIds = new Set(
    rightPanelState.surfaces.flatMap((surface) =>
      surface.kind === "terminal" ? surface.terminalIds : [],
    ),
  );
  const canReuseTerminal = activeThreadKnownSessionsRaw !== null;
  const previewPanelOpen = activeRightPanelSurface?.kind === "preview" && browserAvailable;
  const rightPanelOpen = rightPanelState.isOpen;
  const { active: panelAnimationsActive, durationMs: panelAnimationDurationMs } =
    usePanelAnimationSettings();
  // `usePanelPresence` keeps the last open value and compares it by identity, so it takes the
  // store's own object. An object built in this render is new each time, and renders forever.
  const rightPanelPresence = usePanelPresence(
    rightPanelOpen && activeThreadRef !== null,
    storedRightPanelState,
    panelAnimationsActive,
    activeThreadKey,
    panelAnimationDurationMs,
  );
  const rightPanelPresent = rightPanelPresence.present;
  const rightPanelControlsInPanel =
    shouldUsePlanSidebarSheet && rightPanelPresent && rightPanelOpen;
  const rightPanelControlsAtRoot = rightPanelPresent && !shouldUsePlanSidebarSheet;
  // What the panel draws, which outlives `rightPanelState` while the panel animates closed.
  const renderedRightPanelState =
    rightPanelPresence.value !== null && poppedOut
      ? withoutConversationSurfaces(rightPanelPresence.value)
      : rightPanelPresence.value;
  const renderedRightPanelSurfaces = renderedRightPanelState?.surfaces ?? [];
  const renderedRightPanelSurface =
    renderedRightPanelSurfaces.find(
      (surface) => surface.id === renderedRightPanelState?.activeSurfaceId,
    ) ?? null;
  const previewMiniPlayerVisible =
    activePreviewMiniPlayer?.content.kind === "static-artifact"
      ? !(
          renderedRightPanelSurface?.kind === "scient" &&
          renderedRightPanelSurface.module === "artifact" &&
          renderedRightPanelSurface.artifact.surfaceId ===
            activePreviewMiniPlayer.content.artifact.surfaceId
        )
      : shouldRenderPreviewMiniPlayer(
          activePreviewMiniPlayer?.content ?? null,
          renderedRightPanelSurface,
        );
  const canMaximizeRightPanel = rightPanelOpen;
  // SCIENT-FORK:START — a panel asked to open maximized is drawn so from its first frame.
  const maximizeRequested = useRightPanelStore(
    (state) => state.pendingMaximizeThreadKey === routeThreadKey,
  );
  // An embedded side chat has no panel; a stale maximized flag would hide its own column.
  const rightPanelMaximized =
    !embedded && canMaximizeRightPanel && (rightPanelState.maximized === true || maximizeRequested);
  // SCIENT-FORK:END
  const inlineRightPanelOwnsTitleBar = rightPanelOpen && !shouldUsePlanSidebarSheet;
  const [threadPanelPopoverHandle] = useState(PopoverCreateHandle);
  const [chatCanvasStore] = useState(createChatCanvasStore);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes the preview mini-player store entry once its content opens in the right panel
  useEffect(() => {
    if (!activeThreadRef || !activePreviewMiniPlayer) return;
    const content = activePreviewMiniPlayer.content;
    if (content.kind === "device") return;
    const shouldClose =
      content.kind === "browser"
        ? previewPanelOpen &&
          activeRightPanelSurface?.kind === "preview" &&
          activeRightPanelSurface.resourceId === content.tabId
        : rightPanelOpen &&
          activeRightPanelSurface?.kind === "scient" &&
          activeRightPanelSurface.module === "artifact" &&
          activeRightPanelSurface.artifact.surfaceId === content.artifact.surfaceId;
    if (shouldClose) {
      usePreviewMiniPlayerStore.getState().close(activeThreadRef);
    }
  }, [
    activePreviewMiniPlayer,
    activeRightPanelSurface,
    activeThreadRef,
    previewPanelOpen,
    rightPanelOpen,
  ]);

  const latestRunSettled = isLatestRunSettled(activeLatestRun, activeRuntime);
  const activeThreadProjectId = activeThread?.projectId;
  // SCIENT-FORK:START — a thread without a project has no project ref.
  const activeProjectRef =
    activeThreadEnvironmentId !== null && activeThreadProjectId
      ? scopeProjectRef(activeThreadEnvironmentId, activeThreadProjectId)
      : null;
  // SCIENT-FORK:END
  const activeProject = useProject(activeProjectRef);
  // SCIENT-FORK: the scratch project's stored English title follows the interface language.
  const activeProjectName = activeProject
    ? (scratchProjectDefaultLabel(activeProject, messages) ?? activeProject.title)
    : null;
  const canMoveWorkspace = useAtomValue(canMoveThreadWorkspaceAtom(environmentId));
  const workspacePath = activeThread?.worktreePath ?? activeProject?.workspaceRoot;
  const missingPath = missingWorkspacePath(serverRuntime?.lastError);
  const workspaceError =
    missingPath !== undefined || serverRuntime?.lastErrorCode === WORKSPACE_MISSING_ERROR_CODE;
  const workspaceRecovery = useEnvironmentQuery(
    isServerThread && workspacePath !== undefined && missingPath === workspacePath
      ? filesystemEnvironment.workspaceRecovery({
          environmentId,
          input: {
            path: workspacePath,
            failureKey: serverRuntime?.lastErrorSource ?? activeLatestRun?.runId ?? routeThreadKey,
          },
        })
      : null,
  );
  const missingWorkspace =
    isServerThread &&
    workspacePath !== undefined &&
    missingPath === workspacePath &&
    // A failed check, such as on a connection without filesystem read, must not block sending.
    workspaceRecovery.error === null &&
    workspaceRecovery.data?.entries[0]?.kind !== "directory"
      ? {
          path: workspacePath,
          canLeaveProject: activeThreadShell?.lineage.sideChat !== true,
          changeProject: !activeThread?.worktreePath && activeProject?.isScratch !== true,
          canMove:
            canMoveWorkspace &&
            canOperateThread &&
            activeThreadShell?.archivedAt === null &&
            activeThreadShell.lineage.relationshipToParent !== "subagent" &&
            threadCanStartHandoff(activeThreadShell.handoff),
        }
      : null;
  const activeProjectSettings = resolveProjectSettings(
    settings,
    activeProject?.id ?? null,
    activeProject ?? undefined,
  );
  const activeProjectScripts = activeProject ? resolveProjectScripts(settings, activeProject) : [];
  const { projectCloneBannerItem, projectCloneSendBlockReason } =
    useProjectCloneBanner(activeProjectRef);
  const activeProjectDefaultModelSelection =
    !isServerThread && draftFallback
      ? draftFallback.selection
      : activeProjectSettings.settings.defaultModelSelection;
  // An unpicked draft follows a default changed in Settings. ChatView
  // remounts on return, so this compares state rather than watching changes.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- writes a changed project default model into the composer draft store for an unpicked draft
  useEffect(() => {
    if (draftId === null || isServerThread) return;
    const nextSelection = resolveStaleDraftDefaultModelSelection(
      useComposerDraftStore.getState().getComposerDraft(draftId),
      activeProjectDefaultModelSelection,
    );
    if (nextSelection) {
      setComposerDraftModelSelection(draftId, nextSelection, { replaceOptions: true });
    }
  }, [activeProjectDefaultModelSelection, draftId, isServerThread, setComposerDraftModelSelection]);
  const handleNewThreadInActiveProject = () => {
    startNewThreadForProject(
      activeProjectRef && readNewThreadProjectRef(activeProjectRef),
      handleNewThread,
    );
  };
  const handleNewThreadInActiveProjectStable = useStableCallback(handleNewThreadInActiveProject);
  const projectGroupingSettings = useClientSettings(selectProjectGroupingSettings);
  const activeDraftLogicalProjectKey =
    !isServerThread && activeProject
      ? deriveLogicalProjectKeyFromSettings(activeProject, projectGroupingSettings)
      : undefined;
  const handleOpenDraftProjectSettings = () => {
    if (!activeDraftLogicalProjectKey) return;
    void navigate({
      to: "/projects/$projectKey",
      params: { projectKey: activeDraftLogicalProjectKey },
    });
  };
  const handleOpenDraftProjectSettingsStable = useStableCallback(handleOpenDraftProjectSettings);
  const activeEnvironmentBootstrapComplete = useEnvironmentShellHasSnapshot(
    activeThread?.environmentId ?? null,
  );
  const activeWorkspaceKeyRoot = resolveThreadWorkspaceRoot({
    worktreePath: activeThread?.worktreePath,
    projectCwd: activeProject?.workspaceRoot,
  });
  const activeWorkspaceKey =
    activeThread && activeWorkspaceKeyRoot
      ? `${activeThread.environmentId}:${activeWorkspaceKeyRoot}`
      : null;
  const [pendingFileSurfaceIdsByProject, setPendingFileSurfaceIdsByProject] = useState<
    ReadonlyMap<string, ReadonlySet<string>>
  >(() => new Map());
  const pendingFilesDuringCloseRef = useRef(pendingFileSurfaceIdsByProject);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors pending file surfaces into a ref read by the panel close handler
  useLayoutEffect(() => {
    pendingFilesDuringCloseRef.current = pendingFileSurfaceIdsByProject;
  }, [pendingFileSurfaceIdsByProject]);
  const genericPendingFileSurfaceIds = activeWorkspaceKey
    ? (pendingFileSurfaceIdsByProject.get(activeWorkspaceKey) ?? EMPTY_PENDING_FILE_SURFACE_IDS)
    : EMPTY_PENDING_FILE_SURFACE_IDS;
  // SCIENT-FORK:START — Markdown save state for right-panel surfaces.
  const {
    handleMarkdownAttention,
    guards: {
      pendingSurfaceIds: pendingFileSurfaceIds,
      attentionSurfaceIds: markdownAttentionSurfaceIds,
      departureOptions: markdownDepartureOptions,
    },
  } = useChatMarkdownSurfaceGuards({
    activeThreadRef,
    environmentId: activeThread?.environmentId,
    cwd: activeWorkspaceKeyRoot,
    genericPendingIds: genericPendingFileSurfaceIds,
  });
  // SCIENT-FORK:END
  const handleFilePendingChange = (relativePath: string, pending: boolean) => {
    if (!activeWorkspaceKey) return;
    setPendingFileSurfaceIdsByProject((currentByProject) => {
      const current = currentByProject.get(activeWorkspaceKey) ?? EMPTY_PENDING_FILE_SURFACE_IDS;
      const surfaceId = `file:${relativePath}`;
      if (current.has(surfaceId) === pending) return currentByProject;
      const next = new Set(current);
      if (pending) next.add(surfaceId);
      else next.delete(surfaceId);
      const nextByProject = new Map(currentByProject);
      if (next.size === 0) nextByProject.delete(activeWorkspaceKey);
      else nextByProject.set(activeWorkspaceKey, next);
      return nextByProject;
    });
  };
  const handleFilePendingChangeStable = useStableCallback(handleFilePendingChange);
  // SCIENT-FORK:START — leaving a surface, the thread or the app waits for pending saves.
  const {
    runAfterPendingSurfaceSave: runAfterSurfaceSave,
    runAfterPendingFileSave: runAfterFileSave,
  } = useChatSurfaceDepartureGuards({
    activeThreadRef,
    pendingFileSurfaceIds,
    markdownDepartureOptions,
    activeSurfaceId: activeRightPanelSurface?.id ?? null,
    environmentId: activeThread?.environmentId,
    cwd: activeWorkspaceKeyRoot,
    pendingFileSurfaceIdsByProject,
    handleMarkdownAttention,
  });
  const runAfterPendingSurfaceSave = useRouteGuardedSave(
    runAfterSurfaceSave,
    currentRouteThreadKeyRef,
    routeThreadKey,
  );
  const runAfterPendingFileSave = useRouteGuardedSave(
    runAfterFileSave,
    currentRouteThreadKeyRef,
    routeThreadKey,
  );
  // SCIENT-FORK:END
  const openProjectScriptPreview = useProjectScriptAutoPreview({
    activeThreadRef,
    openPreview,
    canFocusPreview: () =>
      (activeWorkspaceKey === null ||
        (pendingFilesDuringCloseRef.current.get(activeWorkspaceKey)?.size ?? 0) === 0) &&
      (markdownDepartureOptions.getPendingSurfaceIds?.() ?? pendingFileSurfaceIds).size === 0,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drops file surfaces from the right panel store once bootstrap shows the thread has no workspace
  useEffect(() => {
    if (!activeThreadRef || !activeEnvironmentBootstrapComplete) return;
    useRightPanelStore
      .getState()
      .reconcileFileSurfaces(activeThreadRef, activeWorkspaceKeyRoot !== undefined);
  }, [activeEnvironmentBootstrapComplete, activeThreadRef, activeWorkspaceKeyRoot]);

  // SCIENT-FORK:START — browser visits are filed under the thread's project again
  useBrowserHistoryProjectLink({
    threadRef: activeThreadRef,
    projectKey: activeProject
      ? deriveLogicalProjectKeyFromSettings(activeProject, projectGroupingSettings)
      : null,
    settingsHydrated: clientSettingsHydrated,
  });
  // SCIENT-FORK:END
  const activeEnvironment =
    activeThread == null ? null : (environmentById.get(activeThread.environmentId) ?? null);
  const activeEnvironmentUnavailable =
    activeEnvironment !== null && activeEnvironment.connection.phase !== "connected";
  const activeEnvironmentUnavailableLabel = activeEnvironment?.label ?? null;
  const activeEnvironmentUnavailableState = (() => {
    if (!activeEnvironmentUnavailable || !activeEnvironmentUnavailableLabel || !activeEnvironment) {
      return null;
    }

    return {
      environmentId: activeEnvironment.environmentId,
      label: activeEnvironmentUnavailableLabel,
      connection: activeEnvironment.connection,
    };
  })() as EnvironmentUnavailableState | null;
  const activeProjectIsScratch =
    activeProject !== null &&
    isScratchProject(
      activeProject,
      environmentById.get(activeProject.environmentId)?.serverConfig?.scratchWorkspaceRoot ?? null,
    );
  const logicalProjectEnvironments = useLogicalProjectEnvironments(
    activeProject,
    activeProjectIsScratch && draftId !== null,
    draftId !== null,
  );
  const addProjectTargets = useAddProjectTargets(activeProject, logicalProjectEnvironments);
  const hasMultipleEnvironments = logicalProjectEnvironments.length > 1;
  const canAutoBalanceEnvironments = hasMultipleEnvironments && !activeProjectIsScratch;
  const activeEnvironmentOption =
    logicalProjectEnvironments.find(
      (environment) => environment.environmentId === activeThread?.environmentId,
    ) ?? null;
  const showComposerEnvironmentIndicator = shouldShowEnvironmentIndicator({
    activeEnvironment: activeEnvironmentOption,
    canPickEnvironment: hasMultipleEnvironments || addProjectTargets.length > 0,
  });

  const pullRequestLinking = usePullRequestLinking(environmentId);
  // Best effort: the thread already exists, so a failed link is only logged.
  const linkCheckoutPullRequest = useStableCallback((threadRef: ScopedThreadRef, url: string) => {
    pullRequestLinking.changeLink(threadRef, url, true).catch((error: unknown) => {
      console.warn("Failed to link the checked-out pull request to its thread.", error);
    });
  });
  const { handlePreparedPullRequestThreadStable, openPullRequestDialogStable } =
    usePullRequestDraftThread({
      routeKind,
      draftId,
      settings,
      projectGroupingSettings,
      activeProject,
      activeThreadKey,
      isServerThread,
      canCheckoutPullRequestIntoThread,
    });
  const serverConfig = activeThread
    ? (activeEnvironment?.serverConfig ?? null)
    : (primaryEnvironment?.serverConfig ?? null);
  const providerEnvironmentId = (activeThread ? activeEnvironment : primaryEnvironment)
    ?.environmentId;
  const gitCwd = activeProject
    ? projectScriptCwd({
        project: { cwd: activeProject.workspaceRoot },
        worktreePath: activeThread?.worktreePath ?? null,
      })
    : null;
  const providerStatuses = resolveProvidersForCwd(
    (providerEnvironmentId === undefined
      ? undefined
      : providersByEnvironment.get(providerEnvironmentId)) ?? EMPTY_PROVIDERS,
    gitCwd,
  );
  const composerModelSelectionApplies = draftModelSelectionApplies(
    { modelSelectionExplicit: composerModelSelectionExplicit },
    threadHasStarted(activeThread),
  );
  const selectedProviderByThreadId = composerModelSelectionApplies ? composerActiveProvider : null;
  // A handoff can start in the detail projection before the shell catches up.
  const composerThreadModelSelection =
    serverProjection &&
    serverProjection.thread.modelSelection.instanceId !== activeThread?.modelSelection.instanceId &&
    serverLatestRun?.requestedAt &&
    serverLatestRun.requestedAt > (activeThread?.latestRun?.requestedAt ?? "")
      ? serverProjection.thread.modelSelection
      : activeThread?.modelSelection;
  const threadProvider =
    composerThreadModelSelection?.instanceId ??
    activeProjectDefaultModelSelection?.instanceId ??
    null;
  const lockedProvider = deriveLockedProvider({
    thread: activeThread,
    selectedProvider: selectedProviderByThreadId,
    threadProvider,
    providers: providerStatuses,
  });
  const modelPickerLockedProvider = supportsProviderSwitchingViaHandoff ? null : lockedProvider;
  const pullRequestsCapabilityKnown = serverConfig !== null;
  const supportsPullRequests = serverConfig !== null;
  const attachmentEnvironmentConfig = environmentById.get(environmentId)?.serverConfig ?? null;
  const attachmentUploadsCapabilityKnown = attachmentEnvironmentConfig !== null;
  const supportsQuestionAttachments = attachmentEnvironmentConfig !== null;
  const supportsAttachmentUploads = attachmentEnvironmentConfig !== null;
  // SCIENT-FORK: reuse the existing prepared connection observation.
  const activeConnection = Option.getOrNull(usePreparedConnection(environmentId));
  useConnectionTiming(
    environmentId,
    activeConnection !== null &&
      environmentById.get(environmentId)?.connection.phase === "connected",
  );
  const { maxFileAttachmentBytes, indirectRoute } = environmentFileUploadLimit(
    attachmentEnvironmentConfig,
    activeConnection,
  );
  const hasSecuredKeys = useComposerDraftStore(
    (store) =>
      draftId !== null &&
      pastedSecretReferenceFiles(store.getComposerDraft(draftId)?.prompt ?? "").length > 0,
  );
  const workspaceLocked =
    Boolean(activeThread) &&
    isThreadEnvironmentLocked({
      messageCount: activeMessageCount,
      hasRuntime: activeRuntime !== null,
      activeProviderThreadId: serverThread?.activeProviderThreadId ?? null,
    });
  const machineLocked = workspaceLocked || hasSecuredKeys;
  // onEnvironmentChange only retargets an unsent draft. machineLocked alone does not
  // rule out a started thread: one whose machine is offline never loads its
  // messages, so it would otherwise be offered a machine picker that does nothing.
  const canChangeEnvironment =
    hasMultipleEnvironments && !machineLocked && draftId !== null && !draftThread?.promotedTo;

  const loadBalancingSettings = useClientSettings((settings) => ({
    loadBalancingEnabled: settings.loadBalancingEnabled,
    loadBalancingWeights: settings.loadBalancingWeights,
  }));
  const canAutoBalanceDraft = Boolean(
    draftId &&
    !machineLocked &&
    canAutoBalanceEnvironments &&
    loadBalancingSettings.loadBalancingEnabled,
  );
  const composerHasAttachments = useComposerDraftStore((store) => {
    if (!canAutoBalanceDraft) return false;
    const draft = store.getComposerDraft(composerDraftTarget);
    return (draft?.images.length ?? 0) > 0 || (draft?.files.length ?? 0) > 0;
  });
  const automaticEnvironment = Boolean(
    clientSettingsHydrated &&
    canAutoBalanceDraft &&
    draftThread?.environmentSelection !== "manual" &&
    (!composerHasAttachments || Boolean(draftThread?.loadBalancedEnvironmentId)) &&
    (!draftThread?.branch || draftThread.environmentSelection === "auto") &&
    !draftThread?.worktreePath,
  );
  const referencedThreadContexts = useComposerDraftStore(
    useShallow((store) => {
      if (!automaticEnvironment) return EMPTY_THREAD_CONTEXTS;
      const draft = store.getComposerDraft(composerDraftTarget);
      if (!draft?.threadContexts.length) return EMPTY_THREAD_CONTEXTS;
      // Linked prompts can replace text without pruning stored context records.
      const referenced = new Set(collectInlineContextIds(draft.prompt));
      return draft.threadContexts.filter((record) => referenced.has(record.contextId));
    }),
  );
  const autoUpdateEnvironments = automaticEnvironment
    ? logicalProjectEnvironments.flatMap(({ environmentId }) => {
        const environment = environmentById.get(environmentId);
        return environment ? [environment] : [];
      })
    : EMPTY_AUTO_UPDATE_ENVIRONMENTS;
  const systemComposerBannerItems = useSystemComposerBanners({
    activeEnvironment,
    activeEnvironmentUnavailable,
    activeEnvironmentUnavailableState,
    activeThreadEnvironmentId: activeThread?.environmentId ?? null,
    serverConfig,
    hasMultipleRegisteredEnvironments: environments.length > 1,
    automaticEnvironment,
    autoUpdateEnvironments,
  });
  const providerInstanceEntries = providerInstanceEntriesFor(
    providerStatuses,
    settings,
    activeProject?.id ?? null,
  );
  const activeThreadModelInstanceId = activeThread?.modelSelection.instanceId;
  const { selectedProviderEntry, requestedDriverKind } = resolveComposerProviderSelection({
    entries: providerInstanceEntries,
    candidateInstanceIds: [
      selectedProviderByThreadId,
      activeRuntime?.providerInstanceId,
      activeThreadModelInstanceId,
      activeProjectDefaultModelSelection?.instanceId,
    ],
    lockedProvider,
    lockedInstanceId: activeRuntime?.providerInstanceId ?? activeThreadModelInstanceId,
  });
  const selectedProvider = selectedProviderEntry?.driverKind ?? requestedDriverKind;
  const activeProviderInstanceId = selectedProviderEntry?.instanceId ?? null;
  const activeProviderStatus = selectedProviderEntry?.snapshot ?? null;
  const activeUsageModel =
    [
      composerModelSelectionApplies ? composerSelectedModelSelection : null,
      activeThread?.modelSelection,
      activeProjectDefaultModelSelection,
    ].find((selection) => selection?.instanceId === activeProviderInstanceId)?.model ??
    (activeProviderStatus?.driver === "scient" && activeProviderInstanceId
      ? resolveAppModelSelectionForInstance(
          activeProviderInstanceId,
          settings,
          providerStatuses,
          null,
        )
      : null);
  const conversationProviderStatus =
    providerStatuses.find((status) => status.instanceId === activeRuntime?.providerInstanceId) ??
    activeProviderStatus;
  // SCIENT-FORK:START — say when the agent this thread moves to won't run plugin hooks it ran.
  const pluginHookSwitchItem = useHookSwitchBannerItem({
    environmentId,
    previous: isServerThread
      ? providerStatuses.find(
          (status) =>
            status.instanceId ===
            (activeRuntime?.providerInstanceId ?? activeThreadModelInstanceId),
        )
      : undefined,
    // `activeProviderStatus` stays with a started thread's agent until the next message moves it.
    next:
      providerStatuses.find((status) => status.instanceId === selectedProviderByThreadId) ??
      activeProviderStatus ??
      undefined,
  });
  // SCIENT-FORK:END
  const supportsConversationRollback =
    canOperateThread &&
    conversationProviderStatus !== null &&
    conversationProviderStatus.supportsConversationRollback !== false;
  const phase = derivePhase(activeRuntime);
  // SCIENT-FORK:START — saved pre-native queue work that needs recovery says so in the queue.
  const legacyQueueRecoveryError = useLegacyQueueRecoveryError(
    isServerThread ? environmentId : null,
    isServerThread && activeThread ? activeThread.id : null,
  );
  // SCIENT-FORK:END
  const turnDiffSummaries = useThreadCheckpointSummaries(routeThreadDetailRef);
  /**
   * File tools are explicit; completed commands are included because a shell
   * command can mutate the workspace without reporting the paths it touched.
   */
  // SCIENT-FORK:START — a checkpoint the server could not capture leaves a
  // diagnostics affordance in the revert dialog so a missing diff is
  // explainable rather than silent.
  const fileHistoryIssue = findFileHistoryIssue(turnDiffSummaries);
  // SCIENT-FORK:END
  // SCIENT-FORK:START — the agent-spawn rows' model.
  const agentPanelModel = useThreadStructureValue(routeThreadDetailRef, deriveAgentPanelModel);
  // SCIENT-FORK:END
  const serverThreadId = serverThread?.id;
  const serverThreadEnvironmentId = serverThread?.environmentId;
  const setThreadError = makeThreadErrorSetter({
    routeThreadRef,
    routeThreadKey,
    draftId,
    serverThreadRef:
      serverThreadId !== undefined && serverThreadEnvironmentId !== undefined
        ? { threadId: serverThreadId, environmentId: serverThreadEnvironmentId }
        : null,
    setLocalServerErrorsByThreadKey,
    setLocalDraftErrorsByDraftId,
  });
  const {
    pendingApprovals,
    pendingUserInputs,
    activePendingApproval,
    activePendingUserInput,
    activePendingIsResponding,
    respondingRequestIds,
    onRespondToApproval: onRespondToApprovalStable,
    onDismissUserInput: onDismissUserInputStable,
    onSelectActivePendingUserInputOption: onSelectActivePendingUserInputOptionStable,
    onChangeActivePendingUserInputCustomAnswer,
    onAdvanceActivePendingUserInput,
    onAdvanceActivePendingUserInputStable,
    onPreviousActivePendingUserInputQuestion: onPreviousActivePendingUserInputQuestionStable,
  } = usePendingThreadRequests({
    environmentId,
    activeThreadId,
    serverProjection,
    pendingRequests: serverPendingRequests,
    supportsQuestionAttachments,
    composerDraftTarget,
    setComposerDraftPrompt,
    promptRef,
    composerRef,
  });
  const [heldApprovalRequestIds, setHeldApprovalRequestIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const onHeldRequestIdsChange = useStableCallback((requestIds: ReadonlySet<string>) => {
    setHeldApprovalRequestIds((current) => (shallow(current, requestIds) ? current : requestIds));
  });
  // Answering an approval or question on any client resumes quota spending, so include it in the key.
  const usageLimitsKey =
    activeProviderInstanceId === null || (isServerThread && activeThread === undefined)
      ? null
      : [
          routeThreadKey,
          activeProviderInstanceId,
          activeProviderStatus?.driver === "scient" ? (activeUsageModel ?? "") : "",
          activeThread?.latestRun?.runId ?? "",
          activePendingApproval?.requestId ?? activePendingUserInput?.requestId ?? "",
        ].join(":");
  const {
    banner: usageLimitsBanner,
    offered: providerOffersUsageLimits,
    open: openUsageLimits,
    clearFor: clearUsageLimitsFor,
  } = useUsageLimitsPanel({
    environmentId,
    providerEnvironmentId,
    threadKey: routeThreadKey,
    panelKey: usageLimitsKey,
    providerInstanceId: activeProviderInstanceId,
    model: activeUsageModel,
    providerDriver: activeProviderStatus?.driver ?? null,
    providers: providerStatuses,
    sources: serverConfig?.usageLimitSources ?? EMPTY_USAGE_LIMIT_SOURCES,
  });
  // Updating a queued message saves `/usage-limits` as its text.
  const usageLimitsOffered = providerOffersUsageLimits && !queuedRunEdit.isEditing;
  const {
    beginLocalDispatch,
    resetLocalDispatch,
    localDispatchStartedAt,
    // SCIENT-FORK:START — the timeline's working row waits for the prompt being sent.
    localDispatchLatestUserMessageId,
    // SCIENT-FORK:END
    isPreparingWorktree: isLocallyPreparingWorktree,
    isSendBusy,
    localDispatchProviderInstanceId,
    backgroundSubmissionPending,
  } = useLocalDispatchState({
    routeThreadKey,
    environmentId,
    activeThread,
    activeLatestRun,
    latestUserMessageId:
      serverProjection?.messages.findLast((message) => message.role === "user")?.id ?? null,
    phase,
    activePendingApproval: activePendingApproval?.requestId ?? null,
    activePendingUserInput: activePendingUserInput?.requestId ?? null,
    threadError,
  });
  const optimisticCompactionMessage = optimisticUserMessages.at(-1);
  const latestServerUserItem = serverConversationRows.findLast(
    (row) => row.item.type === "user_message",
  )?.item;
  const compactRequestIsActive =
    (isSendBusy &&
      optimisticCompactionMessage !== undefined &&
      isCompactCommandMessage(optimisticCompactionMessage)) ||
    (latestServerUserItem?.type === "user_message" &&
      latestServerUserItem.text.trim().toLowerCase() === "/compact" &&
      latestServerUserItem.attachments.length === 0 &&
      latestServerUserItem.runId === activeActivityRun?.runId &&
      !isLatestRunSettled(activeActivityRun, activeRuntime));
  const compactionSettled = serverCompactionRows.some(
    ({ item }) =>
      item.type === "compaction" &&
      item.runId === activeActivityRun?.runId &&
      (item.status === "completed" ||
        item.status === "failed" ||
        item.status === "interrupted" ||
        item.status === "cancelled"),
  );
  const compactionRunning = serverCompactionRows.some(
    ({ item }) =>
      item.type === "compaction" &&
      item.runId !== null &&
      item.runId === activeRuntime?.activeRunId &&
      item.status === "running",
  );
  const compactCommandIsActive = compactRequestIsActive && !compactionSettled;
  const isCompacting =
    (isSendBusy || phase === "connecting" || phase === "running") &&
    (compactionRunning || compactCommandIsActive);
  const steerInput = {
    compactCommandIsActive,
    compactionRunning,
    activeRunId: activeRuntime?.activeRunId,
  };
  // Stop is read from the rows only for a run that could otherwise be steered.
  const steerableUnlessStopped =
    steerInput.activeRunId != null &&
    threadCanSteer(serverProjection, { ...steerInput, stopRequested: false });
  const stopRequestedRunIds = useThreadStructureValue(
    steerableUnlessStopped ? routeThreadDetailRef : null,
    selectStopRequestedRunIds,
  );
  const canSteer = threadCanSteer(serverProjection, {
    ...steerInput,
    stopRequested:
      steerInput.activeRunId != null && stopRequestedRunIds.includes(steerInput.activeRunId),
  });
  const activeRunPreparing = activeActivityRun?.status === "preparing";
  // Once the server owns the setup run, follow-ups queue behind it.
  const sendQueuesBehindSetup =
    isServerThread && (activeRunPreparing || activeActivityRun?.status === "starting");
  const [setupQueueSendThreadKey, setSetupQueueSendThreadKey] = useState<string | null>(null);
  // Of the rows, the snapshot reads only the latest completed compaction.
  const activeContextWindow = deriveLatestContextWindowSnapshot(
    serverCompactionRows,
    activeThreadLiveTokenUsage,
    activeProviderThread,
  );
  const shellBackgroundTasks = shellPendingBackgroundTasks(serverThreadShell);
  const projectedBackgroundTasks = useThreadStructureValue(
    shellBackgroundTasks === null ? routeThreadDetailRef : null,
    selectPendingBackgroundTasks,
  );
  const pendingBackgroundTasks = shellBackgroundTasks ?? projectedBackgroundTasks;
  const backgroundWorkTurnItems = useThreadStructureValue(
    pendingBackgroundTasks.length > 0 ? routeThreadDetailRef : null,
    makeBackgroundWorkTurnItemsSelector(pendingBackgroundTasks),
  );
  const activeWorkStartedAt =
    deriveActiveWorkStartedAt(activeActivityRun, activeRuntime, localDispatchStartedAt) ??
    runlessWorkStartedAt;
  // Until the server has the run, a send shows the provider it is starting, not the thinking brain.
  const dispatchedProviderEntry =
    providerInstanceEntries.find((entry) => entry.instanceId === localDispatchProviderInstanceId) ??
    selectedProviderEntry;
  const dispatchedProviderStartup =
    dispatchedProviderEntry === undefined
      ? null
      : pendingProviderStartup(serverProjection, dispatchedProviderEntry.instanceId);
  const providerStartingRun =
    activeActivityRun?.providerStartingLabelMsg !== undefined
      ? activeActivityRun
      : isSendBusy &&
          dispatchedProviderEntry !== undefined &&
          dispatchedProviderStartup !== null &&
          (activeActivityRun === null || !ACTIVE_RUN_STATUSES.has(activeActivityRun.status))
        ? presentProviderStarting({
            instanceId: dispatchedProviderEntry.instanceId,
            driver: dispatchedProviderEntry.driverKind,
            displayName: dispatchedProviderEntry.snapshot.displayName,
            phase: dispatchedProviderStartup.phase,
          })
        : null;
  const downloadFileAttachment = async (attachment: ChatFileAttachment) => {
    const connection = readPreparedConnection(environmentId);
    if (!connection) {
      toastManager.add({ type: "error", title: gt`The environment is not connected.` });
      return;
    }

    try {
      const url = await resolveFileAttachmentUrl({
        attachment,
        environmentId,
        httpBaseUrl: connection.httpBaseUrl,
        createAssetUrl: createAttachmentAssetUrl,
      });
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = attachment.name;
      anchor.click();
    } catch (error) {
      toastManager.add({
        type: "error",
        title: gt`Could not download ${{ name: attachment.name }}`,
        description: thrownErrorMessage(error, messages) ?? gt`The attachment is unavailable.`,
      });
    }
  };
  const downloadFileAttachmentStable = useStableCallback(downloadFileAttachment);
  const openFileAttachment = (attachment: ChatFileAttachment) => {
    if (activeThreadRef) {
      useRightPanelStore.getState().openAttachment(activeThreadRef, attachment);
      return;
    }
  };
  const openFileAttachmentStable = useStableCallback(openFileAttachment);
  const { timelineAttachmentUrlById } = useAttachmentPreviewHandoff({
    environmentId,
    threadId,
    serverVisibleTurnItems: serverConversationRows,
    handoff: optimisticState.handoff,
    blobPreviews: optimisticBlobPreviews,
    setOptimisticUserMessages: setHeldOptimisticUserMessages,
  });
  const anchoredTimelineMessages = feedbackSubmissions.flatMap((submission) =>
    submission.status === "interrupted"
      ? []
      : [
          { ...codexFeedbackMessage(submission, "user", messages), runId: null },
          { ...codexFeedbackMessage(submission, "assistant", messages), runId: null },
        ],
  );
  // SCIENT-FORK:START — a queue-admission preview shows in the queue strip, not the timeline.
  const timelineOptimisticMessages = optimisticTimelineMessages(optimisticUserMessages);
  // SCIENT-FORK:END
  const needsChatViewWorkEntries =
    timelineAnchorMessageId !== null || anchoredTimelineMessages.length > 0;
  // ThreadTimeline derives the full work log. ChatView reads work rows, which every tool call
  // replaces, only for scroll anchoring and feedback placement; otherwise it keeps user messages
  // and question cards (for answer folding).
  const workRowsRef = needsChatViewWorkEntries ? routeThreadDetailRef : null;
  const serverWorkRows = useQuietThreadVisibleTurnItems(workRowsRef);
  const serverWorkNodes = useThreadNodes(workRowsRef);
  const timelineEntriesInput = {
    // SCIENT-FORK: without queue-admission previews.
    optimisticMessages: timelineOptimisticMessages,
    anchoredMessages: anchoredTimelineMessages,
    attachmentUrlById: timelineAttachmentUrlById,
    ...(serverProjection === null
      ? {}
      : { attempts: serverProjection.attempts, plans: serverProjection.plans }),
  };
  const serverTimelineRows = needsChatViewWorkEntries
    ? serverWorkRows.filter(isCompleteTurnItemRow)
    : serverConversationRows;
  const serverTimelineEntries = useIncrementalTimelineEntries(activeThreadKey, {
    ...timelineEntriesInput,
    ...(serverProjection === null ? {} : { nodes: serverWorkNodes }),
    visibleTurnItems: serverTimelineRows,
  });
  // SCIENT-FORK: without queue-admission previews.
  const draftTimelineEntries = timelineOptimisticMessages.map(
    (message) =>
      ({
        id: message.id,
        kind: "message",
        createdAt: message.createdAt,
        message,
      }) as const,
  );
  const timelineEntries = isServerThread ? serverTimelineEntries : draftTimelineEntries;
  const readPromptHistory = createPromptHistoryReader({
    threadRef: isServerThread ? routeThreadDetailRef : null,
    entries: timelineEntries,
    renderedRows: serverConversationRows,
  });
  const timelineMessages = timelineEntries.flatMap((entry) =>
    entry.kind === "message" ? [entry.message] : [],
  );
  // SCIENT-FORK:START — correlate locally using message and run identities, never wire them.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- attach a viewport observer to the first assistant row after the server commits the turn
  useEffect(() => {
    if (serverProjection) observeResponse(environmentId, serverProjection.runs, timelineMessages);
  }, [environmentId, serverProjection, timelineMessages]);
  // SCIENT-FORK:END
  // SCIENT-FORK:START — a fork opened from the fork dialog shows once, in place.
  const forkLanding = useForkLanding(routeThreadKey);
  // SCIENT-FORK:END
  // SCIENT-FORK: ChatView's entries now leave out work and reply rows, so an
  // empty thread is one whose live rows are empty too.
  const timelineEmpty = timelineEntries.length === 0 && !hasVisibleRows;
  const displayedTimelineKey = activeThreadKey ?? routeThreadKey;
  const displayedThreadRef = parseScopedThreadKey(displayedTimelineKey);
  // SCIENT-FORK:START — the landing fork's messages wait for their own positioned rows.
  const forkLandingReveal = useForkLandingReveal({
    landing: forkLanding,
    threadKey: routeThreadKey,
    threadExists: isServerThread,
    threadDeleted: threadStatus === "deleted",
    detailLoaded: serverProjection !== null,
    displayedThreadKey: activeThreadKey,
    timelineEmpty,
  });
  // SCIENT-FORK:END
  const {
    worktreeSetup,
    // SCIENT-FORK:START — a bootstrap still setting up counts as working before its run exists.
    liveSnapshot: liveWorktreeSetup,
    // SCIENT-FORK:END
    isPreparingWorktree,
    blocksSend: worktreeSetupBlocksSend,
    retryableRunIds: retryableWorkspacePreparationRunIds,
    begin: beginWorktreeSetup,
    cancel: cancelWorktreeSetup,
    retryPreparation: onRetryWorkspacePreparationStable,
    openSetupTerminal: onOpenWorktreeSetupTerminal,
  } = useWorktreeSetup({
    routeThreadRef,
    ownerKey: draftId ?? routeThreadKey,
    activeThread,
    threadRef: activeThreadRef,
    threadDetailRef: routeThreadDetailRef,
    runs: serverProjection?.runs ?? EMPTY_RUNS,
    activityRun: activeActivityRun,
    localPreparing: isLocallyPreparingWorktree,
    sendQueuesBehindSetup,
    // Include optimistic sends to retire the row before the server echo.
    userMessages: timelineMessages.filter((message) => message.role === "user"),
  });
  // SCIENT-FORK:START — working state: a bootstrap still setting up and a fork being prepared
  // count as work, and the reading end follows the latest turn's state.
  // Durable V2 setup snapshots also cover reloads before the first run starts.
  const awaitingBootstrapTurn =
    activeServerThread !== null &&
    activeServerThread.id === routeThreadRef.threadId &&
    activeLatestRun === null &&
    liveWorktreeSetup?.phase === "running";
  // SCIENT-FORK:START — a bootstrap turn stands in for upstream's runless work.
  const isOriginWorking =
    derivePhaseWorking({ phase, isSendBusy, isCompacting, runlessWorkStartedAt: null }) ||
    awaitingBootstrapTurn;
  // SCIENT-FORK:END
  const isWorking = isOriginWorking || isForkingThread;
  const turnUnfinished = latestTurnUnfinished(activeRunningTurnId, activeLatestRun?.status);
  // The timeline's working row waits for the prompt being sent, and stays while its run starts
  // (chat/timelineWorkingState.ts).
  const timelineWorking = deriveTimelineWorking({
    threadWorking: isWorking,
    onlySendBusy: isOnlySendBusy({
      isSendBusy,
      phase,
      isCompacting,
      awaitingBootstrapTurn,
      isForkingThread,
      isRevertingCheckpoint,
      isPreparingWorktree,
    }),
    dispatchBaselineUserMessageId: localDispatchLatestUserMessageId,
    projection: serverProjection,
    optimisticMessages: optimisticUserMessages,
  });
  // SCIENT-FORK:END
  const onCancelWorktreeSetupStable = useStableCallback(() => void cancelWorktreeSetup());
  const [dockedDraftHeroThreadKey, setDockedDraftHeroThreadKey] = useState<string | null>(null);
  const draftHeroDockRequested =
    activeThreadKey !== null && dockedDraftHeroThreadKey === activeThreadKey;
  const isDraftHeroState = resolveDraftHeroState({
    isLocalDraftThread,
    hasTimelineEntries: draftTimelineEntries.length > 0,
    isWorking,
    draftHeroDockRequested,
    backgroundSubmissionPending,
    hasWorktreeSetupCard: worktreeSetup !== null,
  });
  // SCIENT-FORK:START — keep the picker in its usual place, directly above the composer.
  const homeDraft = useLocation({ select: (location) => location.state.scientHomeDraft });
  const triageDraft = useComposerDraftStore((store) =>
    draftId && activeProjectIsScratch
      ? isTriagePrompt(store.getComposerDraft(draftId)?.prompt ?? "")
      : false,
  );
  const showHomeCards = isDraftHeroState && !!draftId && homeDraft === draftId && !triageDraft;
  const hasStartCards =
    showHomeCards || (isDraftHeroState && activeProjectIsScratch && !triageDraft);
  // SCIENT-FORK:END
  // SCIENT-FORK:START — the draft composer's move always animates, unless motion is reduced.
  const draftHeroMotion = useDraftHeroMotion();
  // SCIENT-FORK:END
  const {
    transitionGroupRef: draftHeroTransitionGroupRef,
    composerAnchorRef: draftHeroComposerAnchorRef,
    captureComposerRect: captureDraftHeroComposerRect,
  } = useDraftHeroLayoutTransition(
    isDraftHeroState,
    // SCIENT-FORK:START — not the opt-in panel animation setting (chat/timelineEntranceMotion.ts).
    draftHeroMotion.animate,
    draftHeroMotion.durationMs,
    // SCIENT-FORK:END
  );
  // SCIENT-FORK:START — the composer's fork command.
  const readLiveTimelineEntries = createLiveTimelineEntriesReader(
    routeThreadDetailRef,
    timelineEntries,
    timelineEntriesInput,
  );
  const onForkConversation = createForkConversationCommand({
    readTimelineEntries: readLiveTimelineEntries,
    timelineEntries,
    activeLatestRun,
    activeRunningTurnId,
    activeThreadId,
    activeThreadEnvironmentId,
    setForkCommandTarget,
  });
  // SCIENT-FORK:END
  // The revert dialog reads only checkpoints, which keep their identity through tool updates.
  const checkpoints = serverProjection?.checkpoints;
  const checkpointScopes = serverProjection?.checkpointScopes;
  const availableRevertTurnCounts = deriveAvailableRevertTurnCounts(serverProjection);
  const threadStartCheckpointAvailable = useThreadStructureValue(
    routeThreadDetailRef,
    serverThreadHistory.hasMoreHistory
      ? selectThreadStartCheckpointInPagedHistory
      : selectThreadStartCheckpointInFullHistory,
  );

  const gitStatusCwd = activeThread?.worktreePath ?? gitCwd;
  const gitStatusAtom =
    gitStatusCwd === null
      ? null
      : vcsEnvironment.status({
          environmentId,
          input: { cwd: gitStatusCwd },
        });
  // The mutation id changes with each finished tool; its readers subscribe to it themselves.
  const workspaceVisit = useWorkspaceVisit({
    threadKey: activeThreadKey,
    detailRef: routeThreadDetailRef,
    // A running thread can change the workspace after this visit's reads began.
    unloaded:
      routeThreadDetailRef !== null &&
      threadStatus !== "live" &&
      threadStatus !== "deleted" &&
      !threadRuntimeIsActive(serverThreadShell?.runtime),
  });
  const threadWorkspace = { detailRef: routeThreadDetailRef, visit: workspaceVisit };
  const gitStatusQuery = {
    data: useThreadChatGitStatus(environmentId, gitStatusCwd, threadWorkspace),
    refresh: useEnvironmentQueryRefresh(gitStatusAtom).refresh,
  };
  // A checkout, reset or pull changes files without a workspace mutation, so Files also keys on
  // Git's HEAD commit, or on its branch from a server that does not send the commit.
  const filesHead = gitStatusQuery.data?.headSha ?? gitStatusQuery.data?.refName ?? null;
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const backgroundThread = use(BackgroundThreadContext);
  // SCIENT-FORK:START
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the desktop process routes agent-opened pages to a window displaying this thread, even when the app is in the background
  useEffect(() => {
    if (embedded || poppedOut || backgroundThread) return;
    const publish = window.desktopBridge?.setWindowThread;
    if (!publish) return;
    void publish(activeThreadKey).catch(() => {});
    return () => {
      void publish(null).catch(() => {});
    };
  }, [activeThreadKey, embedded, poppedOut, backgroundThread]);
  // SCIENT-FORK:END
  // SCIENT-FORK:START — Back and Forward for file tabs; stand down in background like other shortcuts
  useRightPanelTabHistory({
    threadRef: backgroundThread ? null : activeThreadRef,
    keybindings,
    runAfterPendingFileSave,
  });
  // SCIENT-FORK:END
  const ownerDocument = view.document;
  const scriptKeybindings =
    environmentById.get(environmentId)?.serverConfig?.keybindings ?? DEFAULT_RESOLVED_KEYBINDINGS;
  const openInEnvironmentId = activeThread?.environmentId ?? environmentId;
  const availableEditors =
    environmentById.get(openInEnvironmentId)?.serverConfig?.availableEditors ?? [];
  const hostEnvironmentId = useAtomValue(hostEnvironmentIdAtom);
  const remoteOpenState = useRemoteOpenState(openInEnvironmentId);
  const showOpenInPicker = shouldShowOpenInPicker({
    activeProjectName: activeProject?.title,
    activeThreadEnvironmentId: openInEnvironmentId,
    primaryEnvironmentId: primaryEnvironment?.environmentId ?? null,
    hostEnvironmentId,
    remoteOpenMode: remoteOpenState.mode,
  });
  useOpenFavoriteEditorShortcut({
    enabled: showOpenInPicker && !backgroundThread,
    environmentId: openInEnvironmentId,
    keybindings,
    availableEditors,
    openInCwd: gitCwd,
  });
  const manualCompactionProviderAvailable = hasAvailableCompactionProvider({
    providers: providerInstanceEntries,
    driverKind: selectedProvider,
    instanceId: activeProviderInstanceId,
    lockedInstanceId: lockedProvider
      ? (activeRuntime?.providerInstanceId ?? activeThread?.modelSelection.instanceId ?? null)
      : null,
  });
  const [resumeCompactionPermanentlyDismissed, setResumeCompactionPermanentlyDismissed] =
    useLocalStorage(
      `t3code:resume-compaction-dismissed:${environmentId}:${activeProviderInstanceId ?? "claudeAgent"}`,
      false,
      Schema.Boolean,
    );
  const nativeResumeCompactionDismissed = hasDismissedResumeCompaction(
    (serverProjection?.runtimeRequests ?? [])
      .filter((request) => request.kind === "user_input" && request.status === "resolved")
      .map((request) => ({
        kind: "user-input.resolved",
        payload: { answers: request.answers },
      })),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- persists the server-reported resume compaction dismissal to localStorage
  useEffect(() => {
    if (nativeResumeCompactionDismissed && !resumeCompactionPermanentlyDismissed) {
      setResumeCompactionPermanentlyDismissed(true);
    }
  }, [
    nativeResumeCompactionDismissed,
    resumeCompactionPermanentlyDismissed,
    setResumeCompactionPermanentlyDismissed,
  ]);
  // SCIENT-FORK:START — messages present active Scient skills beside provider-native ones.
  const disabledSkills = applyThreadToolOverrides(
    activeProjectSettings.settings,
    serverProjection?.thread.toolOverrides,
  ).disabledSkills;
  const effectiveActiveProviderSkills = useEffectiveActiveProviderSkills({
    environmentId,
    routeKind,
    activeThreadId,
    activeProjectId: activeProject?.id ?? null,
    selectedProvider,
    activeProviderStatus,
    gitCwd,
    disabledSkills,
  });
  // SCIENT-FORK:END
  const [dismissedFallbackWindow, setDismissedFallbackWindow] = useLocalStorage(
    `t3code:fallback-notice-dismissed:${environmentId}`,
    null,
    DismissedFallbackWindowSchema,
  );
  const providerStatusDismissalKey = getProviderStatusDismissalKey(
    providerEnvironmentId,
    activeProviderStatus,
  );
  const providerStatusDismissed = useProviderStatusBannerDismissed(providerStatusDismissalKey);
  const visibleProviderStatus = shouldShowProviderStatusBanner(
    activeProviderStatus,
    providerStatusDismissed,
  )
    ? activeProviderStatus
    : null;
  const hasTimelineTopBanner =
    (Boolean(visibleThreadError) && !isTokenLimitError) || visibleProviderStatus !== null;
  const activeProjectCwd = activeProject?.workspaceRoot ?? null;
  const activeThreadWorktreePath = activeThread?.worktreePath ?? null;
  const activeWorkspaceRoot = resolveThreadWorkspaceRoot({
    worktreePath: activeThreadWorktreePath,
    projectCwd: activeProjectCwd,
  });
  useFileCitationTarget(
    activeThreadRef,
    citationLocation,
    activeWorkspaceRoot,
    runAfterPendingFileSave,
  );
  // SCIENT-FORK:START — hold a fork's panel until its pending PDF positions are applied.
  const forkPdfContinuityPending = useForkPdfContinuityPending(
    activeThreadRef,
    activeWorkspaceRoot,
  );
  // The panel renders its tabs: never in a side chat, nor while a fork's panel is held.
  const rightPanelContentShown = !embedded && !forkPdfContinuityPending;
  // SCIENT-FORK:END
  const activeTerminalLaunchContext =
    terminalUiLaunchContext?.threadId === activeThreadId ? terminalUiLaunchContext : null;
  const liveIsGitRepo = gitStatusQuery.data?.isRepo;
  const gitUnavailable = gitStatusQuery.data?.gitAvailability === "missing";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records live git repo status in the session cache read while the status query is unavailable
  useEffect(() => {
    if (gitStatusCwd !== null && liveIsGitRepo !== undefined && !gitUnavailable) {
      rememberCheckoutIsRepo(environmentId, gitStatusCwd, liveIsGitRepo);
    }
  }, [environmentId, gitStatusCwd, gitUnavailable, liveIsGitRepo]);
  // SCIENT-FORK:START — a missing Git install reads as no repository; diffs need a project.
  const knownIsGitRepo = gitUnavailable
    ? false
    : (liveIsGitRepo ?? recallCheckoutIsRepo(environmentId, gitStatusCwd));
  const isGitRepo = knownIsGitRepo ?? true;
  // SCIENT-FORK:END
  // A plain folder holding tracked repositories has turn diffs without being a Git repository.
  const diffAvailable =
    // SCIENT-FORK:START — branch changes use the draft's checkout; turn diffs need a server thread.
    hasProjectWorkspace &&
    ((gitStatusCwd !== null && isGitRepo) ||
      (isServerThread &&
        ((activeProject?.trackedFolders?.length ?? 0) > 0 ||
          turnDiffSummaries.some((summary) => summary.repositories !== undefined))));
  // SCIENT-FORK:END
  // SCIENT-FORK:START — fork baseline and new-worktree availability.
  const {
    hasForkBaseline,
    forkOriginThreadId,
    forkBaselineAssistantMessageId,
    forkWorktreeAvailability,
  } = deriveForkTimelineBaseline({
    readTimelineEntries: readLiveTimelineEntries,
    turnDiffSummaries,
    activeThread,
    inheritedAssistantMessageId,
    isGitRepo,
    forkDialogOpen: forkCommand.forkDialogOpen,
    forkCommandTarget: forkCommand.forkCommandTarget,
    timelineEntries,
  });
  // SCIENT-FORK:END
  // Provider-native subagents cannot take messages; approvals and questions go to the top-level parent.
  const showProviderSubagentBar = isProviderSubagent;
  const composerMounted = !showProviderSubagentBar;
  const providerSubagentModels = selectedProviderEntry?.models ?? EMPTY_PROVIDER_MODELS;
  // Providers can report dated model ids or aliases.
  const providerSubagentModelSlug = selectedProviderEntry
    ? resolveSelectableModel(
        selectedProviderEntry.driverKind,
        activeThread?.modelSelection.model,
        providerSubagentModels,
      )
    : null;
  const providerSubagentCatalogModel = providerSubagentModels.find(
    (model) => model.slug === providerSubagentModelSlug,
  );
  const providerSubagentModelLabel = providerSubagentCatalogModel
    ? getTriggerDisplayModelName(providerSubagentCatalogModel, selectedProviderEntry?.driverKind)
    : formatModelSlugName(activeThread?.modelSelection.model ?? "");
  const providerSubagentEffortLabel =
    activeThread === undefined
      ? null
      : formatModelSelectionEffort(
          activeThread.modelSelection,
          providerSubagentModels,
          reportedModelSelection,
        );
  const terminalShortcutLabelOptions = {
    context: {
      terminalFocus: true,
      terminalOpen: Boolean(terminalUiState.terminalOpen),
    },
  };
  const toggleTerminalShortcutLabel = shortcutLabelForCommand(
    keybindings,
    "terminal.toggle",
    terminalShortcutLabelOptions,
  );
  const splitTerminalShortcutLabel = shortcutLabelForCommand(
    keybindings,
    "terminal.split",
    terminalShortcutLabelOptions,
  );
  const splitTerminalVerticalShortcutLabel = shortcutLabelForCommand(
    keybindings,
    "terminal.splitVertical",
    terminalShortcutLabelOptions,
  );
  const newTerminalShortcutLabel = shortcutLabelForCommand(
    keybindings,
    "terminal.new",
    terminalShortcutLabelOptions,
  );
  const closeTerminalShortcutLabel = shortcutLabelForCommand(
    keybindings,
    "terminal.close",
    terminalShortcutLabelOptions,
  );

  const {
    needsLoadBalancing,
    loadBalancing,
    refreshBeforeSend,
    onAutoEnvironmentStable,
    autoEnvironmentLabel,
    isEnvironmentChanging,
    readPendingEnvironmentChange,
    onEnvironmentChangeStable,
  } = useDraftEnvironmentRouting({
    draftId,
    draftThread,
    envLocked: machineLocked,
    automaticEnvironment,
    logicalProjectEnvironments,
    environmentById,
    providersByEnvironment,
    loadBalancingSettings,
    referencedThreadContexts,
    activeProviderInstanceId,
    selectedProvider,
    composerHasAttachments,
    activeProjectKey: activeProject
      ? `${activeProject.environmentId}:${activeProject.workspaceRoot}`
      : null,
    activeProjectIsScratch,
    projectGroupingSettings,
    sendInFlightRef,
  });

  const composerIdentity = composerTargetKey(composerDraftTarget);
  const previousComposerIdentity = useRef({ thread: activeThreadKey, draft: composerIdentity });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refocuses the composer DOM editor when its draft target changes within the same thread
  useLayoutEffect(() => {
    const previous = previousComposerIdentity.current;
    previousComposerIdentity.current = { thread: activeThreadKey, draft: composerIdentity };
    if (previous.thread === activeThreadKey && previous.draft !== composerIdentity) {
      const composer = composerRef.current;
      if (composer) composer.focusAt(composer.readSnapshot().cursor);
    }
  }, [activeThreadKey, composerIdentity, composerRef]);
  const { focusComposer: focusComposerStable, scheduleComposerFocus: scheduleComposerFocusStable } =
    useComposerFocus(composerRef);
  const canInterruptRunningThread =
    canOperateThread && deriveCanInterruptRunningThread(activeThread !== undefined, activeRuntime);
  // SCIENT-FORK:START — the owned acknowledgement composes the original interrupt command.
  const performInterrupt = async () => {
    // SCIENT-FORK:END
    if (
      !activeThread ||
      !readEnvironmentScope(activeThread.environmentId, AuthOrchestrationOperateScope)
    )
      return;
    const result = await interruptThreadTurn({
      environmentId,
      input: { threadId: activeThread.id },
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      setThreadError(
        activeThread.id,
        thrownErrorMessage(error, messages) ?? gt`Failed to interrupt the current turn.`,
      );
    }
    // SCIENT-FORK:START — only an accepted command keeps the acknowledgement.
    return result._tag !== "Failure";
    // SCIENT-FORK:END
  };
  // SCIENT-FORK:START — acknowledge Stop while durable cancellation finishes.
  const performInterruptStable = useStableCallback(performInterrupt);
  const interrupts = useThreadStructureValue(
    canInterruptRunningThread ? routeThreadDetailRef : null,
    selectInterrupts,
  );
  const { isStopping, onInterrupt } = useStopGeneration({
    threadKey: activeThreadKey,
    runId: activeRunningTurnId ?? activeLatestRun?.runId ?? null,
    canInterrupt: canInterruptRunningThread,
    projection: serverProjection ? { runs: serverProjection.runs, turnItems: interrupts } : null,
    operation: performInterruptStable,
  });
  // SCIENT-FORK:END
  const onInterruptStable = useStableCallback(onInterrupt);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window listener for the desktop snapshot event that focuses the composer
  useEffect(
    () => (embedded || poppedOut ? undefined : subscribeSnapShotComposerFocus(focusComposerStable)),
    [embedded, poppedOut, focusComposerStable],
  );
  const insertArtifactTemplate = (template: CodexArtifactTemplate) => {
    const composer = composerRef.current;
    if (!composer) return;

    const currentDraft = composer.getSendContext().prompt;
    const prompt = codexArtifactTemplatePromptToAppend(currentDraft, template);
    if (prompt !== null && !composer.insertTextAtEnd(prompt, { ensureLeadingBoundary: true })) {
      toastManager.add({
        type: "error",
        title: gt`Unable to add to chat`,
        description: gt`The composer is busy; try again once it is ready.`,
      });
      return;
    }
    scheduleComposerFocusStable();
  };
  const insertArtifactTemplateStable = useStableCallback(insertArtifactTemplate);
  const draftPodcastPromptInChat = useStableCallback((request: string) => {
    if (!composerRef.current?.insertTextAtEnd(request, { ensureLeadingBoundary: true })) {
      toastManager.add({
        type: "error",
        title: gt`Unable to add to chat`,
        description: gt`The composer is busy; try again once it is ready.`,
      });
      return;
    }
    if (activeThreadRef) useRightPanelStore.getState().setMaximized(activeThreadRef, false);
    scheduleComposerFocusStable();
  });
  const openPodcastForThread = useStableCallback(async (sources?: PodcastStart) => {
    if (!activeProjectRef || !activeProject || !activeWorkspaceRoot) return;
    try {
      await startThreadPodcast({
        previous: activeThreadRef,
        sources,
        createDraft: async () => {
          const draft = await handleNewThread(activeProjectRef, {
            freshDraft: true,
            envMode: activeThreadWorktreePath ? "worktree" : "local",
            worktreePath: activeThreadWorktreePath,
            branch: activeThreadWorktreePath ? (activeThread?.branch ?? null) : null,
          });
          return draft ? scopeThreadRef(environmentId, draft.threadId) : undefined;
        },
      });
    } catch (cause) {
      toastManager.add({
        type: "error",
        title: gt`Could not open the podcast composer.`,
        ...(cause instanceof Error ? { description: cause.message } : {}),
      });
    }
  });
  const sendAppMessage = async (text: string) => {
    if (!isServerThread || activeThreadId === null) {
      throw new Error(gt`Messages from apps need a started thread.`);
    }
    const result = await startThreadTurn({
      environmentId,
      input: {
        threadId: activeThreadId,
        message: { messageId: newMessageId(), role: "user", text, attachments: [] },
        runtimeMode,
        interactionMode: DEFAULT_INTERACTION_MODE,
        dispatchMode: "queue",
      },
    });
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      throw error instanceof Error ? error : new Error(gt`Could not send the app's message.`);
    }
  };
  const sendAppMessageStable = useStableCallback(sendAppMessage);
  const queuedRunsControlRef = useRef<QueuedRunsControlHandle>(null);
  const steerNextQueuedMessage = (repeat = false) =>
    routeKind !== "draft" && queuedRunsControlRef.current?.steerNext(repeat) === true;
  const steerNextQueuedMessageStable = useStableCallback(steerNextQueuedMessage);

  const {
    activatePanelTerminalStable,
    addTerminalContextToDraftStable,
    addTerminalSurfaceStable,
    closePanelTerminalStable,
    lastInvokedScriptByProjectId,
    runProjectScriptStable,
    runShellCommandStable,
    setTerminalOpenStable,
    splitPanelTerminalStable,
    splitPanelTerminalVerticalStable,
    toggleTerminalVisibilityStable,
    shortcuts: terminalShortcuts,
  } = useChatTerminalActions({
    routeThreadKey,
    currentRouteThreadKeyRef,
    runAfterPendingFileSave,
    openProjectScriptPreview,
    environmentId,
    composerRef,
    terminalUiState,
    activeThread,
    activeThreadId,
    activeThreadRef,
    activeProject,
    activeRightPanelSurface,
    runningTerminalIds,
    activeServerOrderedTerminalIds,
    activeTerminalLabelsById,
    panelTerminalIds,
    canReuseTerminal,
    gitCwd,
    setTerminalUiLaunchContext,
    setThreadError,
  });
  const {
    saveProjectScript: saveProjectScriptStable,
    updateProjectScript: updateProjectScriptStable,
    deleteProjectScript: deleteProjectScriptStable,
  } = useProjectScriptEditing({
    environmentId,
    project: activeProject,
    settings,
  });
  const canOperatePreview = useEnvironmentScope(
    activeThreadRef?.environmentId ?? null,
    AuthPreviewOperateScope,
  );
  // SCIENT-FORK:START — openers for the right-panel surfaces Scient adds.
  const {
    addNewTabSurface,
    addDocumentsSurface,
    addSourcesSurface,
    addComputeSurface,
    openScientSourcePdf,
    openFileSurfaceNow,
    openFileSourceSurface,
  } = useScientRightPanelOpeners({
    activeThreadRef,
    activeProject,
    activeWorkspaceRoot,
    runAfterPendingFileSave,
  });
  // SCIENT-FORK:END
  const shownPreviewMiniPlayer =
    activeThreadRef &&
    activePreviewMiniPlayer &&
    previewMiniPlayerVisible &&
    (activePreviewMiniPlayer.content.kind === "device" || canOperatePreview)
      ? activePreviewMiniPlayer
      : null;
  const canvasPreview = useThreadPreviewCanvasSource(activeThreadRef, shownPreviewMiniPlayer);
  const detailsCardThread = embedded ? null : activeThreadRef;
  const threadPanelInlineOpen = useRightPanelStore((state) =>
    selectThreadPanelOpen(state.threadPanelVisibilityByThreadKey, detailsCardThread, "inline"),
  );
  // Selects only the mode, so canvas resizes rerender the chat view only when the
  // card switches presentation.
  const threadPanelPresentation = useStore(
    chatCanvasStore,
    (state) =>
      resolveChatCanvasModel({
        measurements: selectCanvasMeasurements(state, rightPanelOpen),
        detailsCardMeasurement: state.detailsCardMeasurement,
        threadRef: detailsCardThread,
        preview: canvasPreview,
        detailsCardInlineOpen: threadPanelInlineOpen,
      }).detailsCardMode,
  );
  const threadPanelOpen = useRightPanelStore((state) =>
    selectThreadPanelOpen(
      state.threadPanelVisibilityByThreadKey,
      activeThreadRef,
      threadPanelPresentation,
    ),
  );
  const supportsThreadPullRequests = serverConfig !== null;
  const visiblePullRequests = visibleThreadPullRequests(
    (activeThreadShell ?? activeThread)?.pullRequests ?? [],
  );
  const visiblePullRequestCount = visiblePullRequests.length;
  const pullRequestsSurfaceAvailable =
    isServerThread && supportsThreadPullRequests && visiblePullRequestCount > 0;
  const linkedItemsSurfaceAvailable =
    pullRequestsSurfaceAvailable ||
    (isServerThread && (activeThreadShell?.issues?.length ?? 0) > 0);
  // SCIENT-FORK:START — file surfaces report handled HTML and LaTeX presentation requests.
  const { handleHtmlPresentationRequestHandled, handleLatexPresentationRequestHandled } =
    useFilePresentationRequestHandlers(activeThreadRef);
  // SCIENT-FORK:END
  const { eligible: projectedSubagents, rolledBackOnlyChildThreadIds } =
    partitionProjectionSubagents(serverProjection);
  const pendingSubagentTasks = (activeThreadShell?.pendingBackgroundTasks ?? []).flatMap((task) =>
    task.kind === "subagent" ? [task] : [],
  );
  const subagentsOwnerRef = isServerThread && !embedded ? activeThreadRef : null;
  const rawChildSubagentShells = useDescendantSubagentShells(subagentsOwnerRef);
  const subagentChildShellsComplete = useSubagentChildShellsComplete(subagentsOwnerRef);
  const childSubagentShells = filterNonRolledBackSubagentShells(
    rawChildSubagentShells,
    rolledBackOnlyChildThreadIds,
  );
  const reopenedRemoteTasks = useReopenedRemoteTasks(subagentsOwnerRef);
  const hasActiveSubagents = hasActiveFamilySubagents({
    projectedSubagents,
    pendingSubagentTasks,
    runningSubagentCount: activeThreadShell?.runningSubagentCount ?? 0,
    childSubagentShells,
    reopenedRemoteTaskIds: reopenedRemoteTasks,
  });
  const subagentsSurfaceAvailable =
    isServerThread &&
    activeThreadId !== null &&
    (pendingSubagentTasks.length > 0 ||
      (activeThreadShell?.runningSubagentCount ?? 0) > 0 ||
      hasAnyThreadSubagents({
        currentThreadId: activeThreadId,
        projection: serverProjection,
        shells: childSubagentShells,
        childShellsComplete: subagentChildShellsComplete,
      }));
  // Built only from hook outputs that keep their identity, so the compiler reuses the map and
  // timeline rows skip a render each time this view does.
  let subagentRequests: ReadonlyMap<ThreadId, "approval" | "user_input"> | undefined;
  if (rawChildSubagentShells.length > 0) {
    const runs = serverProjection?.runs;
    const subagents = serverProjection?.subagents;
    const rolledBack = partitionProjectionSubagents(
      runs && subagents ? { runs, subagents } : null,
    ).rolledBackOnlyChildThreadIds;
    const next = new Map<ThreadId, "approval" | "user_input">();
    for (const shell of filterNonRolledBackSubagentShells(rawChildSubagentShells, rolledBack)) {
      const request = subagentRequest(shell);
      if (request) next.set(shell.id, request);
    }
    if (next.size > 0) subagentRequests = next;
  }
  const subagentsTabStatus = [...(subagentRequests?.values() ?? [])].includes("approval")
    ? ("approval" as const)
    : subagentRequests !== undefined
      ? ("user_input" as const)
      : hasActiveSubagents
        ? ("running" as const)
        : null;
  const proactiveSubagents =
    isServerThread && !embedded
      ? deriveProactiveSubagentsKey({
          subagents: projectedSubagents,
          childSubagentShells,
          reopenedRemoteTaskIds: reopenedRemoteTasks,
        })
      : { key: null, activeKey: null };
  // The thread's own change request, placed against the project it belongs to. Without a
  // project there is nothing to resolve it against, so the caller falls back to the browser.
  const activeProjectRepository = sourceControlClients.repositorySelector(
    activeProject?.repositoryIdentity,
  );
  const {
    linked: linkedThreadPullRequest,
    linkedKey: linkedThreadPullRequestKey,
    hasDetail: hasLinkedPullRequestDetail,
  } = useThreadLinkedPullRequest({
    serverThreadRef: isServerThread ? activeThreadRef : null,
    environmentId: activeThreadRef?.environmentId ?? null,
    persisted: isServerThread
      ? (activeThreadShell?.linkedPullRequest ?? activeThread?.linkedPullRequest ?? null)
      : (activeThread?.linkedPullRequest ?? null),
    projectId: activeProject?.id ?? null,
    projectRepository: activeProjectRepository,
    threadBranch: activeThread?.branch ?? null,
    gitStatus: gitStatusQuery.data ?? null,
  });
  const proactivePullRequestsKey = pullRequestsSurfaceAvailable
    ? JSON.stringify(
        visiblePullRequests.map((link) => [link.host, link.repository, link.number]).sort(),
      )
    : linkedThreadPullRequestKey;
  useProactivePanels({
    threadRef: isServerThread && !embedded ? activeThreadRef : null,
    enabled: settings.proactivePanelsEnabled && !shouldUsePlanSidebarSheet && !embedded,
    poppedOut,
    settingsHydrated: clientSettingsHydrated,
    threadDetailLoading,
    runningTurnId: activeRunningTurnId,
    latestRun: activeLatestRun,
    latestRunSettled,
    turnDiffSummaries,
    isGitRepo: gitStatusQuery.data?.isRepo,
    linkedPullRequest: linkedThreadPullRequest,
    hasLinkedPullRequestDetail,
    pullRequestsKey: proactivePullRequestsKey,
    pullRequestsCapabilityKnown,
    supportsPullRequests,
    pullRequestsSurfaceAvailable,
    visiblePullRequestCount,
    subagentsKey: proactiveSubagents.key,
    activeSubagentsKey: proactiveSubagents.activeKey,
    hasActiveSubagents,
    onDiffPanelOpen,
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- consumes a pending maximize request from the right panel store once the panel can maximize
  useEffect(() => {
    if (!canMaximizeRightPanel) return;
    if (useRightPanelStore.getState().consumeMaximizeRequest(routeThreadRef)) {
      useRightPanelStore.getState().setMaximized(routeThreadRef, true);
    }
  }, [canMaximizeRightPanel, routeThreadRef]);
  // SCIENT-FORK:START — compute-owned tabs stop their compute context before they close, and a
  // file edited while that happens keeps its tab.
  const closeComputeOwnedSurfaces = useCloseComputeOwnedSurfaces({
    activeThreadRef,
    activeWorkspaceRoot,
    commands: computeSessionCommands,
  });
  const prepareRightPanelSurfaceClose = (surfaces: readonly RightPanelSurface[]) =>
    closeComputeOwnedSurfaces(surfaces).then(
      (closed) => {
        if (!closed || currentRouteThreadKeyRef.current !== routeThreadKey) return false;
        const pendingSurfaceIds =
          markdownDepartureOptions.getPendingSurfaceIds?.() ?? pendingFileSurfaceIds;
        const latestPendingFiles =
          activeWorkspaceKey === null
            ? undefined
            : pendingFilesDuringCloseRef.current.get(activeWorkspaceKey);
        if (
          surfaces.some(
            (surface) => pendingSurfaceIds.has(surface.id) || latestPendingFiles?.has(surface.id),
          )
        ) {
          toastManager.add({
            type: "info",
            title: gt`File kept open`,
            description: gt`The file changed while its compute session was stopping.`,
          });
          return false;
        }
        return true;
      },
      (error: unknown) => {
        toastManager.add({
          type: "error",
          title: gt`Unable to close the panel`,
          description:
            error instanceof Error ? error.message : gt`The panel close could not be completed.`,
        });
        return false;
      },
    );
  // SCIENT-FORK:END
  const {
    closeSurface: closeRightPanelSurfaceNow,
    closeOtherSurfaces: closeOtherRightPanelSurfacesNow,
    closeSurfacesToRight: closeRightPanelSurfacesToRightNow,
    closeAllSurfaces: closeAllRightPanelSurfacesNow,
    closeSelectedSurfaces: closeSelectedRightPanelSurfacesNow,
  } = useRightPanelSurfaceClose({
    threadRef: activeThreadRef,
    terminalLabelsById: activeTerminalLabelsById,
    // SCIENT-FORK:START
    prepareClose: prepareRightPanelSurfaceClose,
    // SCIENT-FORK:END
  });
  // SCIENT-FORK:START — a surface with a pending save finishes saving before it closes.
  const closeRightPanelSurface = (surface: RightPanelSurface) =>
    runAfterPendingSurfaceSave([surface.id], () => closeRightPanelSurfaceNow(surface));
  const closeRightPanelSurfaceStable = useStableCallback(closeRightPanelSurface);
  const closeSelectedRightPanelSurfaces = useStableCallback(
    (surfaces: readonly RightPanelSurface[]) =>
      runAfterPendingSurfaceSave(
        surfaces.map((surface) => surface.id),
        () => closeSelectedRightPanelSurfacesNow(surfaces),
      ),
  );
  const closeOtherRightPanelSurfaces = (surface: RightPanelSurface) =>
    runAfterPendingSurfaceSave(
      rightPanelState.surfaces.filter((entry) => entry.id !== surface.id).map((entry) => entry.id),
      () => closeOtherRightPanelSurfacesNow(surface),
    );
  const closeOtherRightPanelSurfacesStable = useStableCallback(closeOtherRightPanelSurfaces);
  const closeRightPanelSurfacesToRight = (surface: RightPanelSurface) => {
    const surfaceIndex = rightPanelState.surfaces.findIndex((entry) => entry.id === surface.id);
    if (surfaceIndex < 0) return;
    runAfterPendingSurfaceSave(
      rightPanelState.surfaces.slice(surfaceIndex + 1).map((entry) => entry.id),
      () => closeRightPanelSurfacesToRightNow(surface),
    );
  };
  const closeRightPanelSurfacesToRightStable = useStableCallback(closeRightPanelSurfacesToRight);
  const closeAllRightPanelSurfaces = () =>
    runAfterPendingSurfaceSave(
      rightPanelState.surfaces.map((surface) => surface.id),
      () => closeAllRightPanelSurfacesNow(),
    );
  const closeAllRightPanelSurfacesStable = useStableCallback(closeAllRightPanelSurfaces);
  // SCIENT-FORK:END
  const persistThreadSettingsForNextTurn = async (input: {
    threadId: ThreadId;
    createdAt: string;
    assertCurrent?: () => void;
    modelSelection?: ModelSelection;
    branch?: string;
    runtimeMode: RuntimeMode;
    interactionMode: ProviderInteractionMode;
  }): Promise<AtomCommandResult<void, unknown>> => {
    if (!serverThread) {
      return AsyncResult.success(undefined);
    }

    let result: AtomCommandResult<void, unknown> = AsyncResult.success(undefined);
    const metadataUpdate = resolveThreadMetadataUpdateForNextTurn({
      currentModelSelection: serverThread.modelSelection,
      ...(input.modelSelection ? { nextModelSelection: input.modelSelection } : {}),
      currentBranch: serverThread.branch,
      ...(input.branch ? { nextBranch: input.branch } : {}),
    });
    if (metadataUpdate) {
      input.assertCurrent?.();
      result = mapAtomCommandResult(
        await updateThreadMetadata({
          environmentId,
          input: {
            threadId: input.threadId,
            ...metadataUpdate,
          },
        }),
        () => undefined,
      );
      if (result._tag === "Failure") {
        return result;
      }
    }

    if (input.runtimeMode !== serverThread.runtimeMode) {
      input.assertCurrent?.();
      result = mapAtomCommandResult(
        await setThreadRuntimeMode({
          environmentId,
          input: {
            threadId: input.threadId,
            runtimeMode: input.runtimeMode,
            createdAt: input.createdAt,
          },
        }),
        () => undefined,
      );
      if (result._tag === "Failure") {
        return result;
      }
    }

    if (input.interactionMode !== serverThread.interactionMode) {
      input.assertCurrent?.();
      result = mapAtomCommandResult(
        await setThreadInteractionMode({
          environmentId,
          input: {
            threadId: input.threadId,
            interactionMode: input.interactionMode,
            createdAt: input.createdAt,
          },
        }),
        () => undefined,
      );
    }
    return result;
  };

  const {
    showScrollToBottom,
    unreadBelowCount,
    setUnreadBelowCount,
    setAnswerActionsHiddenBelow,
    timelinePositioningPending,
    responseFollow,
    isTimelineAtLogicalEndStable,
    onComposerPageScrollKeyDownStable,
    onComposerPageScrollKeyUpStable,
    onComposerPageScrollReleaseStable,
    scrollToEnd,
    onTimelineAnchorReadyStable,
    onTimelineAnchorSizeChangedStable,
    onIsAtEndChange,
    captureSendReadingPosition,
    frameSubmittedMessage,
    releaseUnusedTimelineAnchor,
    attachTimelineViewport,
  } = useReadingFollow({
    legendListRef,
    composerOverlayElement,
    loadOldestHistory: serverThreadHistory.hasMoreHistory ? loadOldestTimelineHistory : undefined,
    composerTimelineInset,
    routeThreadKey,
    activeThreadKey,
    isServerThread,
    detailLoaded: serverProjection !== null,
    runs: serverProjection?.runs,
    conversationRows: serverConversationRows,
    workRows: serverWorkRows,
    threadStatus,
    activeActivityRun,
    activeRunningTurnId,
    timelineEntries,
    timelineAnchorMessageId,
    timelineMessages,
    isDraftHeroState,
    hasLatestRun: activeLatestRun !== null,
    turnUnfinished,
    currentRouteThreadKeyRef,
    setTimelineAnchor,
  });
  // SCIENT-FORK:START — the reader's queued messages stay reachable (chat/queuedRunsInView.ts).
  const [queuedRunsElement, setQueuedRunsElement] = useState<HTMLDivElement | null>(null);
  const queuedRunsHiddenBelow = useQueuedRunsInView({
    listRef: legendListRef,
    element: queuedRunsElement,
    composerInset: composerTimelineInset,
    threadKey: routeThreadKey,
    ownQueuedIds: optimisticUserMessages.flatMap((message) =>
      message.queueAdmission === undefined ? [] : [message.id],
    ),
    readerAtEnd: isTimelineAtLogicalEndStable,
    following: responseFollow.promptId !== null,
  });
  const showEndControl = showScrollToBottom || queuedRunsHiddenBelow;
  // SCIENT-FORK:END

  // SCIENT-FORK:START — the same thread re-resolving (a reconnect) must not pull the caret out of
  // a browser page or a document the person is typing in; opening a thread still focuses.
  const composerAutoFocusThreadIdRef = useRef<string | null>(null);
  const focusComposerOnThreadOpen = useStableCallback(() => {
    const opened = composerAutoFocusThreadIdRef.current !== (activeThread?.id ?? null);
    composerAutoFocusThreadIdRef.current = activeThread?.id ?? null;
    if (
      opened ||
      shouldRefocusComposerOnWindowFocus(document.activeElement, document.getSelection())
    ) {
      focusComposerStable();
    }
  });
  // SCIENT-FORK:END
  useFocusComposerOnThreadOpen(
    activeThreadRef,
    workspaceLayoutElement,
    !embedded,
    terminalUiState.terminalOpen,
    isCoarsePointer ? ignoreComposerFocus : focusComposerOnThreadOpen,
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window focus listener that refocuses the composer after the window regains focus on a fine pointer
  useEffect(() => {
    if (
      embedded ||
      !activeThread?.id ||
      terminalUiState.terminalOpen ||
      isMobileViewport ||
      isCoarsePointer
    ) {
      return;
    }
    let frame: number | null = null;
    const doc = view.document;
    let focusedOnBlur = doc.activeElement;
    const onWindowBlur = () => {
      focusedOnBlur = doc.activeElement;
    };
    const onWindowFocus = () => {
      if (frame !== null) window.cancelAnimationFrame(frame);
      // Wait an extra frame after window focus so the composer treats focus as an expansion request.
      frame = window.requestAnimationFrame(() => {
        frame = window.requestAnimationFrame(() => {
          frame = null;
          if (doc.fullscreenElement) return;
          if (doc.querySelector("[data-mcp-app-fullscreen]") !== null) return;
          // Tab in from the browser toolbar focuses a new control; switching windows back
          // restores the old one, which still yields to the composer.
          const active = doc.activeElement;
          if (active !== focusedOnBlur && active?.matches(":focus-visible")) return;
          if (
            !isInSideChatPane(doc.activeElement) &&
            shouldRefocusComposerOnWindowFocus(doc.activeElement, doc.getSelection())
          ) {
            focusComposerStable();
          }
        });
      });
    };
    view.addEventListener("blur", onWindowBlur);
    view.addEventListener("focus", onWindowFocus);
    return () => {
      view.removeEventListener("blur", onWindowBlur);
      view.removeEventListener("focus", onWindowFocus);
      if (frame !== null) window.cancelAnimationFrame(frame);
    };
  }, [
    activeThread?.id,
    embedded,
    focusComposerStable,
    isCoarsePointer,
    isMobileViewport,
    terminalUiState.terminalOpen,
    view,
  ]);

  // SCIENT-FORK:START — retire admitted previews permanently so editing or deleting a queue row
  // cannot reveal them again.
  const queuedAdmissionIds = new Set(
    serverProjection?.runs
      .filter((run) => run.status === "queued")
      .map((run) => run.userMessageId) ?? [],
  );
  if (
    optimisticUserMessages.some(
      (message) => message.queueAdmission && queuedAdmissionIds.has(message.id),
    )
  ) {
    setOptimisticUserMessages(
      optimisticUserMessages.filter(
        (message) => !message.queueAdmission || !queuedAdmissionIds.has(message.id),
      ),
    );
  }
  // SCIENT-FORK:END

  const activeWorktreePath = activeThread?.worktreePath ?? null;
  const derivedEnvMode: DraftThreadEnvMode = resolveEffectiveEnvMode({
    activeWorktreePath,
    hasServerThread: isServerThread,
    draftThreadEnvMode: isLocalDraftThread ? draftThread?.envMode : undefined,
    preparingWorktree: isPreparingWorktree,
  });
  const canOverrideServerThreadEnvMode = Boolean(
    isServerThread &&
    activeThread &&
    activeMessageCount === 0 &&
    activeThread.worktreePath === null &&
    !workspaceLocked,
  );
  if (
    !canOverrideServerThreadEnvMode &&
    (pendingServerThreadEnvModeEntry !== null || pendingServerThreadBranchEntry !== null)
  ) {
    setPendingServerThreadEnvModeEntry(null);
    setPendingServerThreadBranchEntry(null);
  }
  const pendingServerThreadEnvMode =
    pendingServerThreadEnvModeEntry !== null &&
    pendingServerThreadEnvModeEntry.threadId === activeThread?.id
      ? pendingServerThreadEnvModeEntry.mode
      : null;
  const pendingServerThreadBranchEntryForThread =
    pendingServerThreadBranchEntry?.threadId === activeThread?.id
      ? pendingServerThreadBranchEntry
      : null;
  // Read here so the compiler caches the setter on the id alone: activeThreadId sits behind hook calls and the
  // thread object changes with every update, either of which rebuilds the details panel and overlay hosts.
  // The closure, not a stable wrapper: a checkout resolving after a thread switch must write its own thread.
  const pendingBranchThreadId = activeThread?.id ?? null;
  const setPendingServerThreadBranch = (branch: string | null) => {
    if (pendingBranchThreadId !== null) {
      setPendingServerThreadBranchEntry({ threadId: pendingBranchThreadId, branch });
    }
  };
  const envMode: DraftThreadEnvMode = canOverrideServerThreadEnvMode
    ? (pendingServerThreadEnvMode ?? draftThread?.envMode ?? derivedEnvMode)
    : derivedEnvMode;
  const activeThreadBranch =
    canOverrideServerThreadEnvMode && pendingServerThreadBranchEntryForThread !== null
      ? pendingServerThreadBranchEntryForThread.branch
      : (activeThread?.branch ?? null);
  const startFromOrigin = isLocalDraftThread
    ? (draftThread?.startFromOrigin ?? false)
    : canOverrideServerThreadEnvMode
      ? (pendingServerThreadStartFromOriginByThreadId[activeThread?.id ?? ""] ??
        activeProjectSettings.settings.newWorktreesStartFromOrigin)
      : false;
  const worktreeRepositoryChoices = useWorktreeRepositoryChoices(activeProject, {
    revalidateOnReturn: isLocalDraftThread || canOverrideServerThreadEnvMode,
  });
  const workspaceModesOffered = offersWorkspaceModes({
    isScratchProject: activeProjectIsScratch,
    isGitRepo,
    tracksGitRepositories: worktreeRepositoryChoices.tracksGitRepositories,
  });
  const showComposerContextStrip =
    !embedded &&
    shouldShowComposerContextStrip({
      isDraftHeroState,
      persistInActiveThreads: settings.persistComposerContextStrip,
      hasActiveProject: activeProject !== null && !showProviderSubagentBar,
      workspaceModesOffered,
      showEnvironmentIndicator: showComposerEnvironmentIndicator,
    });
  const rememberedWorktreeRepositories = useRememberedWorktreeRepositories(activeProject ?? null);
  const sendEnvMode = resolveSendEnvMode({
    requestedEnvMode: envMode,
    isGitRepo,
    tracksGitRepositories: worktreeRepositoryChoices.tracksGitRepositories,
  });
  const prepareWorktreeOnEdit = useStableCallback(() => {
    if (!isLocalDraftThread || sendEnvMode !== "worktree" || activeWorktreePath) return;
    createWorktreeWhileTyping(
      appAtomRegistry,
      vcsEnvironment,
      serverConfig,
      activeProject,
      activeThreadBranch,
      startFromOrigin,
    );
  });
  // Only a new thread's draft holds a choice; anything else leaves it to the server's default.
  const worktreeRepositories = resolveWorktreeRepositorySelection({
    choices: worktreeRepositoryChoices.choices,
    chosen: isLocalDraftThread
      ? (draftThread?.worktreeRepositories ?? rememberedWorktreeRepositories)
      : undefined,
  }).strategyRepositories;
  const localCheckoutBranchMismatch = isServerThread
    ? resolveLocalCheckoutBranchMismatch({
        effectiveEnvMode: envMode,
        activeWorktreePath,
        activeThreadBranch,
        currentGitBranch: gitStatusQuery.data?.refName ?? null,
      })
    : null;
  const publishComposerOverlayHeight = (height: number) => {
    const nextHeight = Math.ceil(height);
    if (nextHeight <= 0) return;
    if (composerTimelineInsetRef.current !== nextHeight) {
      composerTimelineInsetRef.current = nextHeight;
      setComposerTimelineInset(nextHeight);
    }
    // Reserve the expanded composer height for the terminal drawer and empty placeholder.
    // Keep it while the mobile strip collapses, but allow growth from approvals or tasks.
    // A hero overlay fills the pane, so reserve only its stack.
    const stack = composerOverlayElement?.querySelector<HTMLElement>(
      '[data-chat-composer-stack="true"]',
    );
    const expandedComposerHeight =
      isDraftHeroState && stack ? Math.ceil(stack.getBoundingClientRect().height) : nextHeight;
    const mobileCollapsed = Boolean(
      stack?.querySelector('[data-chat-composer-mobile-collapsed="true"]'),
    );
    if (!mobileCollapsed) composerExpandedHeightRef.current = expandedComposerHeight;
    const reservedHeight = Math.max(composerExpandedHeightRef.current, expandedComposerHeight);
    if (composerReservedHeightRef.current !== reservedHeight) {
      composerReservedHeightRef.current = reservedHeight;
      setComposerReservedHeight(reservedHeight);
    }
    const mainSurface = composerOverlayElement?.querySelector<HTMLElement>(
      '[data-chat-composer-main-surface="true"]',
    );
    const button =
      composerOverlayElement?.parentElement?.querySelector<HTMLElement>("[data-scroll-to-end]");
    const clearance =
      composerOverlayElement && mainSurface && button
        ? resolveScrollToEndClearance({
            overlayHeight: nextHeight,
            mainSurfaceTop: mainSurface.getBoundingClientRect().top,
            button: button.getBoundingClientRect(),
            attachments: Array.from(
              composerOverlayElement.querySelectorAll<HTMLElement>(
                '[data-composer-banner-surface="attached"]',
              ),
              (element) => element.getBoundingClientRect(),
            ),
          })
        : nextHeight;
    setScrollToEndClearance(clearance);
  };
  const publishComposerOverlayHeightStable = useStableCallback(publishComposerOverlayHeight);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the composer overlay element before paint for a new thread or composer mount
  useLayoutEffect(() => {
    if (!composerOverlayElement) return;
    composerTimelineInsetRef.current = 0;
    composerReservedHeightRef.current = 0;
    composerExpandedHeightRef.current = 0;
    publishComposerOverlayHeightStable(composerOverlayElement.getBoundingClientRect().height);
  }, [
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- A thread switch or a composer mount/unmount must re-measure the overlay for the new timeline.
    activeThreadKey,
    composerMounted,
    composerOverlayElement,
    publishComposerOverlayHeightStable,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observes the composer overlay element's size before paint and publishes its height
  useLayoutEffect(() => {
    if (!composerOverlayElement) return;

    const updateHeight = () => {
      publishComposerOverlayHeightStable(composerOverlayElement.getBoundingClientRect().height);
    };

    updateHeight();
    // The hero overlay fills the pane, so the composer's own growth only shows on its stack.
    const stack = isDraftHeroState
      ? composerOverlayElement.querySelector<HTMLElement>('[data-chat-composer-stack="true"]')
      : null;
    return observeResize(
      stack ? [composerOverlayElement, stack] : composerOverlayElement,
      updateHeight,
    );
  }, [
    composerOverlayElement,
    isDraftHeroState,
    publishComposerOverlayHeightStable,
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- The scroll-to-bottom button changes the overlay's height without resizing the observed node first.
    showEndControl,
  ]);
  const readActiveThreadReferenceCopyTarget = useActiveCopyReferenceReader({
    panelRef: embedded ? null : activeThreadRef,
    workspaceRoot: gitCwd ?? activeProjectCwd ?? null,
    thread:
      activeThreadRef === null || !isServerThread
        ? null
        : {
            threadRef: activeThreadRef,
            title: activeThread?.title ?? "",
            pullRequests: activeThread?.pullRequests,
            linkedPullRequestUrl: linkedThreadPullRequest?.url ?? null,
          },
  });
  const copyActiveThreadReference = () => {
    const target = readActiveThreadReferenceCopyTarget();
    if (target === null) return;
    void copyActiveReference(target, { notifySuccess: true });
  };
  const copyActiveThreadReferenceStable = useStableCallback(copyActiveThreadReference);
  const pullRequestPanelTarget = activeThread
    ? threadPullRequestPanelTarget({
        projectId: activeThread.projectId,
        pullRequests: visiblePullRequests,
        linkedPullRequest: linkedThreadPullRequest,
        branchPullRequest: activeThreadShell?.branchPullRequest ?? activeThread.branchPullRequest,
      })
    : null;
  const {
    activateRightPanelSurfaceStable,
    addDeviceSurfaceStable,
    addDiffSurfaceStable,
    addFilesSurfaceStable,
    addPullRequestSurfaceStable,
    addPullRequestsSurfaceStable,
    addSubagentsSurfaceStable,
    closePreviewPanelStable,
    copyRightPanelFilePathStable,
    createBrowserSurface,
    createBrowserSurfaceStable,
    keepFileSurfaceStable,
    moveRightPanelSurfacesStable,
    onOpenToolDiffStable,
    openChangesFromThreadPanelStable,
    openFileSurfaceStable,
    toggleRightPanelMaximizedStable,
    toggleRightPanelStable,
    toggleThreadPanelStable,
    shortcuts: rightPanelShortcuts,
  } = useRightPanelActions({
    diffAvailable,
    activeWorkspaceRoot,
    runAfterPendingFileSave,
    openFileSurfaceNow,
    activeThreadRef,
    activeRightPanelSurface,
    serverSettings: serverConfig?.settings ?? null,
    pullRequestPanelTarget,
    threadPanelPresentation,
    embedded,
    browserAvailable,
    canOperatePreview,
    diffOpen,
    previewPanelOpen,
    rightPanelOpen,
    canMaximizeRightPanel,
    rightPanelMaximized,
    supportsPullRequests,
    pullRequestsSurfaceAvailable: linkedItemsSurfaceAvailable,
    subagentsSurfaceAvailable,
    onDiffPanelOpen,
  });
  const pullRequestSurfaceAvailable = supportsPullRequests && pullRequestPanelTarget !== null;
  const {
    acknowledgeActiveThreadWoke,
    activeBranchMismatchKey,
    attentionNow,
    workNow,
    childInputNow,
    goalNow,
    handleSwitchCheckoutToThread,
    handleSwitchCheckoutToThreadStable,
    isRestoringThreadBranch,
    onOpenRelatedThreadStable,
    sendStandaloneCommand,
    setBranchMismatchDismissTick,
    showBranchMismatchBanner,
    threadStatusLine,
    shortcuts: threadLifecycleShortcuts,
  } = useThreadLifecycle({
    environmentId,
    routeThreadKey,
    currentRouteThreadKeyRef,
    // SCIENT-FORK:START — a restored branch returns focus through the composer's own path.
    scheduleComposerFocus: scheduleComposerFocusStable,
    // SCIENT-FORK:END
    canOperateThread,
    clientSettingsHydrated,
    activeThread,
    activeThreadId,
    activeThreadRef,
    threadDetailRef: routeThreadDetailRef,
    activeThreadKey,
    activeThreadShell,
    threadDriver: lockedProvider,
    activeLatestRun,
    limitRecoveryHoldsSnooze,
    activeProjectCwd,
    serverConfig,
    runtimeMode,
    isWorking,
    // A waiting run is checkpoint drain; Stop there reaches its background work.
    runIsLive: (isWorking && activeRuntime?.status !== "waiting") || phase === "connecting",
    pendingBackgroundTasks,
    turnItems: backgroundWorkTurnItems,
    activePendingApproval,
    activePendingUserInput,
    localCheckoutBranchMismatch,
    gitStatusQuery,
    composerRef,
    composerDraftTarget,
    sendInFlightRef,
    setOptimisticUserMessages,
    setThreadError,
    clearUsageLimitsFor,
    beginLocalDispatch,
    resetLocalDispatch,
    scrollToEnd,
    persistThreadSettingsForNextTurn,
  });
  // SCIENT-FORK: the Goal and Plan chips send their commands through the same path as the goal row.
  const sendModeChipCommand = useStableCallback(sendStandaloneCommand);
  const originLink = (() => {
    if (origin === null) return null;
    if (origin.kind === "workflow") {
      const { environmentId: env, runId: run, workflow, step } = origin.run;
      const title = `${workflow} · ${step}`;
      return {
        kind: origin.kind,
        title,
        description: gt`Open workflow run: ${{ title }}`,
        open: (): void => void navigate({ to: "/workflows", search: { env, run } }),
      };
    }
    const { ref } = origin;
    const isSource = origin.kind === "fork" || origin.kind === "launched";
    const title =
      originTitle || origin.title?.trim() || (isSource ? gt`Source thread` : gt`Parent thread`);
    // Embedded, the parent is the view around it.
    const showsOrigin =
      (embedded && origin.kind === "side-chat") ||
      (parentPanel !== undefined && scopedThreadKey(parentPanel.hostRef) === scopedThreadKey(ref));
    return {
      kind: origin.kind,
      title,
      description:
        origin.kind === "fork"
          ? gt`Forked from ${{ title }}`
          : origin.kind === "launched"
            ? gt`Started by ${{ title }}`
            : gt`Open parent thread: ${{ title }}`,
      ...(originEnvironmentId !== null
        ? { environmentLabel: originEnvironmentLabel ?? activeThread?.linkOrigin?.label ?? "" }
        : {}),
      ...(showsOrigin
        ? {}
        : {
            open: (): void => void onOpenRelatedThreadStable(ref.threadId, ref.environmentId),
          }),
    };
  })();
  const openOriginStable = useStableCallback(() => originLink?.open?.());
  // A fork names its source where it branched off, and a launch in its first message.
  const timelineOriginLink =
    originLink === null || originLink.kind === "fork" || originLink.kind === "launched"
      ? null
      : {
          title: originLink.title,
          sideChat: originLink.kind === "side-chat",
          ...("environmentLabel" in originLink
            ? { environmentLabel: originLink.environmentLabel }
            : {}),
          ...(originLink.kind === "workflow"
            ? { relation: { label: gt`Step of the workflow run`, actionLabel: gt`Open run` } }
            : {}),
          ...(originLink.open === undefined ? {} : { open: openOriginStable }),
        };
  const activeThreadHasCompactableConversation = hasCompactableConversation({
    visibleTurnItems: serverConversationRows,
    hasMoreHistory: serverThreadHistory.hasMoreHistory,
    latestUserMessageAt: serverThread?.latestUserMessageAt ?? null,
  });
  const freshSessionAvailable =
    activeMessageCount > 0 && serverConfig?.environment.capabilities.freshContext === true;
  const freshSessionArmed = useFreshSessionArmed(routeThreadKey);
  const freshSessionPending = freshSessionAvailable && freshSessionArmed;
  const pendingHandoffSelection =
    (composerModelSelectionApplies ? composerSelectedModelSelection : null) ??
    composerThreadModelSelection;
  const pendingHandoffSelectionUsable = providerInstanceEntries.some(
    (entry) =>
      entry.instanceId === pendingHandoffSelection?.instanceId &&
      entry.enabled &&
      entry.isAvailable,
  );
  // The active provider thread stays the previous provider's until the new one's run starts, which
  // is after the pending handoff is committed.
  const contextWindowIsSelectedProviders =
    activeProviderThread === undefined ||
    !pendingHandoffSelectionUsable ||
    pendingHandoffSelection == null ||
    canContinueConversation(
      activeProviderThread.providerInstanceId,
      pendingHandoffSelection.instanceId,
      providerStatuses,
    );
  const pendingHandoff = usePendingHandoffRow(
    environmentId,
    providerEnvironmentId,
    gitCwd,
    useThreadStructureValue(routeThreadDetailRef, selectPendingHandoffSource),
    pendingHandoffSelectionUsable ? pendingHandoffSelection : null,
    freshSessionPending,
  );
  // A send in flight is already taking the merged context along.
  const mergeBackPending =
    !isSendBusy &&
    hasPendingMergeBack(serverProjection?.thread.id, serverProjection?.contextTransfers);
  const compactThreadUnavailable =
    !canOperateThread ||
    !activeThread ||
    !activeThreadHasCompactableConversation ||
    !activeProject ||
    !isServerThread ||
    !manualCompactionProviderAvailable ||
    isRevertingCheckpoint ||
    threadDetailLoading ||
    isPreparingWorktree ||
    activeEnvironmentUnavailable ||
    feedbackUploading ||
    pendingApprovals.length > 0 ||
    pendingUserInputs.length > 0;
  // A typed /compact queues behind a running turn, so only the immediate compaction waits for idle.
  // Draft content only gates the imperative Compact action. Reading it there keeps
  // the first keystroke and clearing a prompt from re-rendering the conversation.
  const compactDisabled = compactThreadUnavailable || isWorking || missingWorkspace !== null;
  // The context window is the current conversation's, so neither a handoff destination nor
  // the fresh session armed by /clear inherits it.
  const resumeCompactionDeadlineMs =
    activeContextWindow &&
    pendingHandoff === null &&
    !freshSessionPending &&
    resolveIdleCompaction(
      settings,
      activeProviderInstanceId ?? ProviderInstanceId.make("claudeAgent"),
    ) !== "off" &&
    !resumeCompactionPermanentlyDismissed &&
    !nativeResumeCompactionDismissed &&
    !compactThreadUnavailable &&
    !hasHeldQueuedRuns &&
    multipleModelSelections === null
      ? resumeCompactionAvailableAtMs({
          provider: selectedProvider,
          usedTokens: activeContextWindow.usedTokens,
          updatedAt: activeContextWindow.updatedAt,
          promptCacheTtlMs: activeThreadLiveTokenUsage?.promptCacheTtlMs,
        })
      : null;
  const resumeCompactionAvailable = useDeadlinePassed(resumeCompactionDeadlineMs);
  const resumeCompactionTokens =
    activeContextWindow && resumeCompactionAvailable ? activeContextWindow.usedTokens : null;
  const [fullHistoryThreadKeys, setFullHistoryThreadKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const keepFullHistory = fullHistoryThreadKeys.has(routeThreadKey);
  const setKeepFullHistory = (threadKey: string, keep: boolean) => {
    setFullHistoryThreadKeys((current) => {
      if (current.has(threadKey) === keep) return current;
      const next = new Set(current);
      if (keep) next.add(threadKey);
      else next.delete(threadKey);
      return next;
    });
  };
  // While a question, approval or queued edit owns the composer, its text belongs to that, not the next send.
  const canRunThreadCommand =
    activePendingApproval === null && pendingUserInputs.length === 0 && !queuedRunEdit.isEditing;
  const freshSessionCommandAvailable = freshSessionAvailable && canRunThreadCommand;
  const composerDraftTargetKey = composerTargetKey(composerDraftTarget);
  const composerSendHeld = useComposerSendHeld(composerDraftTargetKey);
  const cancelHeldSendStable = useStableCallback(() => {
    cancelHeldComposerSend(composerDraftTargetKey);
    focusComposerStable();
  });
  const toggleKeepFullHistory = () => {
    cancelHeldComposerSend(composerDraftTargetKey);
    setKeepFullHistory(routeThreadKey, !keepFullHistory);
  };
  const toggleKeepFullHistoryStable = useStableCallback(toggleKeepFullHistory);
  const armFreshSessionStable = useStableCallback(() => armFreshSession(routeThreadKey));
  const handleRestoreThreadBranch = () => {
    if (!canWriteSourceControl) return;
    if (gitStatusQuery.data?.hasWorkingTreeChanges) {
      if (activeThreadKey !== null) openBranchRestoreConfirm(activeThreadKey);
      return;
    }
    void handleSwitchCheckoutToThread();
  };
  const handleRestoreThreadBranchStable = useStableCallback(handleRestoreThreadBranch);
  const feedbackBannerItems = feedbackSubmissions.flatMap((submission) => {
    const item = feedbackBannerItem(
      submission,
      () => {
        setFeedbackSubmissionsByThreadKey((current) => ({
          ...current,
          [routeThreadKey]: (current[routeThreadKey] ?? []).filter(
            (entry) => entry.id !== submission.id,
          ),
        }));
      },
      messages,
    );
    return item ? [item] : [];
  });
  // SCIENT-FORK:START — the limit banner's "Continue with" resumes, so resume comes first.
  const { onResume, onResumeWith, isResuming } = useComposerResume({
    environmentId,
    routeThreadKey,
    currentRouteThreadKeyRef,
    activeThread,
    resumableRunId,
    hasHeldQueuedRuns,
    canResume: canResume && missingWorkspace === null,
    isSendBusy,
    isRevertingCheckpoint,
    threadDetailLoading,
    activeEnvironmentUnavailable,
    runtimeMode,
    localCheckoutBranchMismatch,
    composerRef,
    persistThreadSettingsForNextTurn,
    clearUsageLimitsFor,
    scrollToEnd,
    setThreadError,
  });
  const failedModel = activeThread?.modelSelection;
  const nowMinute = useNowMinute();
  const continueWith =
    limitRecoveryRun !== null && canResume && failedModel
      ? resolveUsageLimitContinueWith({
          currentSelection: failedModel,
          fallbackSelection: activeProjectSettings.settings.fallbackModelSelection,
          providers: providerStatuses,
          now: Date.parse(`${nowMinute}:00Z`),
          settings,
          projectId: activeThread?.projectId ?? null,
        })
      : undefined;
  // SCIENT-FORK:END
  const limitRecoveryBanner = useUsageLimitRecoveryBannerItem(
    limitRecoveryRun !== null && activeThreadShell !== null
      ? {
          runId: limitRecoveryRun.runId,
          errorCode: serverRuntime?.lastErrorCode ?? null,
          resetAt: limitRecoveryResetAt,
          isRetry: limitRecoveryResetAt !== (activeThreadShell.runtime?.usageLimitResetAt ?? null),
          stoppedAt:
            limitRecoveryRun.completedAt ??
            limitRecoveryRun.requestedAt ??
            activeThreadShell.updatedAt,
          settled: activeThreadShell.settledOverride === "settled",
          requestPending: pendingApprovals.length > 0 || pendingUserInputs.length > 0,
          recovery: activeThreadShell.limitRecovery ?? null,
          snoozedUntil: activeThreadShell.snoozedUntil,
          timestampFormat,
          // SCIENT-FORK:START — continue at once with another signed-in model.
          ...(continueWith
            ? {
                continueWith: {
                  modelName: continueWith.modelName,
                  onContinue: () => void onResumeWith(continueWith.selection),
                },
              }
            : {}),
          // SCIENT-FORK:END
          onChange: async (limitRecovery) => {
            const result = await updateThreadMetadata({
              environmentId,
              input: { threadId: activeThreadShell.id, limitRecovery },
            });
            if (result._tag === "Failure") throw squashAtomCommandFailure(result);
          },
        }
      : null,
    messages,
  );
  // SCIENT-FORK:START — an imported thread says where it came from until its
  // first provider session starts.
  const cloudThread = useCloudThreadBanner(activeServerThread);
  const conversationImportBanner = useConversationImportBanner(
    activeServerThread,
    cloudThread.continuedFrom,
  );
  const cloudMovedBanner = cloudThread.moved;
  // SCIENT-FORK:END
  const threadHandoffBannerItem = useThreadHandoffBannerItem(activeThreadShell);
  const codexCliNotice = useCodexCliNotice({
    environmentId,
    provider: activeProviderStatus,
    config: serverConfig,
    onOpenProviderSetup: (instanceId) =>
      void navigate({ to: "/settings/providers", search: { environmentId, instanceId } }),
  });
  const composerBannerItems = (() => {
    // SCIENT-FORK:START — the imported-conversation and token-limit notices.
    const conversationImportItems = [conversationImportBanner, cloudMovedBanner].filter(
      (item) => item !== null,
    );
    const tokenLimitItems = tokenLimitBannerItems({
      hasTokenLimitNotice,
      tokenLimitNoticeKey,
      onDismissed: incrementDismissTick(setThreadErrorBannerDismissTick),
      resolve: messages,
    });
    // SCIENT-FORK:END
    const handoffItems = threadHandoffBannerItem === null ? [] : [threadHandoffBannerItem];
    const fallbackSelection = draftFallback?.selection;
    const defaultSelection = draftDefaultModelSelection ?? draftImplicitDefaultModelSelection;
    const fallback =
      !isServerThread &&
      multipleModelSelections === null &&
      !composerModelSelectionExplicit &&
      draftFallback?.fallback &&
      (!composerSelectedModelSelection ||
        (composerSelectedModelSelection.instanceId === fallbackSelection?.instanceId &&
          composerSelectedModelSelection.model === fallbackSelection?.model))
        ? draftFallback.fallback
        : null;
    const fallbackWindow = fallback
      ? `${fallback.provider.instanceId}:${fallback.window.id}:${fallback.resetsAt ?? ""}`
      : null;
    const fallbackItems: ComposerBannerStackItem[] =
      fallback &&
      fallbackSelection &&
      defaultSelection &&
      fallbackWindow !== dismissedFallbackWindow
        ? [
            modelFallbackBannerItem(
              {
                fallbackModelName:
                  providerStatuses
                    .find((provider) => provider.instanceId === fallbackSelection.instanceId)
                    ?.models.find((model) => model.slug === fallbackSelection.model)?.name ??
                  fallbackSelection.model,
                defaultProviderName: fallback.provider.displayName ?? fallback.provider.driver,
                limitLabel: fallback.limitLabel,
                resetsAt: fallback.resetsAt,
                timestampFormat,
                onDismiss: () => setDismissedFallbackWindow(fallbackWindow),
              },
              messages,
            ),
          ]
        : [];
    const limitRecoveryItems = limitRecoveryBanner === null ? [] : [limitRecoveryBanner];
    const codexCliItems =
      codexCliNotice === null || limitRecoveryBanner !== null || activePendingApproval !== null
        ? []
        : [codexCliNotice];
    const extensionStatusBanner = extensionStatusBannerItem(
      deriveProviderExtensionStatuses(serverProjection),
    );
    const extensionStatusItems = extensionStatusBanner === null ? [] : [extensionStatusBanner];
    const usageLimitsItems = usageLimitsBanner === null ? [] : [usageLimitsBanner];
    const projectCloneItems = projectCloneBannerItem === null ? [] : [projectCloneBannerItem];
    // An approval's feedback goes to that approval; the armed session waits for the next message.
    // SCIENT-FORK:START — plugin hooks the next agent won't run.
    const pluginHookItems = pluginHookSwitchItem === null ? [] : [pluginHookSwitchItem];
    // SCIENT-FORK:END
    const freshSessionItems =
      freshSessionPending && activePendingApproval === null
        ? [freshSessionBannerItem(() => disarmFreshSession(routeThreadKey), messages)]
        : [];
    const heldSendItems = composerSendHeld
      ? [
          heldComposerSendBannerItem(
            { draftTarget: composerDraftTarget, onCancel: cancelHeldSendStable },
            messages,
          ),
        ]
      : [];
    if (!localCheckoutBranchMismatch || !showBranchMismatchBanner || !activeBranchMismatchKey) {
      return [
        ...codexCliItems,
        ...feedbackBannerItems,
        ...fallbackItems,
        ...limitRecoveryItems,
        ...extensionStatusItems,
        ...usageLimitsItems,
        ...projectCloneItems,
        ...pluginHookItems,
        ...freshSessionItems,
        ...heldSendItems,
        ...systemComposerBannerItems,
        ...tokenLimitItems,
        ...conversationImportItems,
        ...handoffItems,
      ];
    }
    return [
      ...conversationImportItems,
      ...codexCliItems,
      ...feedbackBannerItems,
      ...fallbackItems,
      ...limitRecoveryItems,
      ...extensionStatusItems,
      ...usageLimitsItems,
      ...projectCloneItems,
      ...pluginHookItems,
      ...freshSessionItems,
      ...heldSendItems,
      ...systemComposerBannerItems,
      ...tokenLimitItems,
      ...handoffItems,
      branchMismatchBannerItem(
        {
          mismatchKey: activeBranchMismatchKey,
          mismatch: localCheckoutBranchMismatch,
          restoreDisabled: !canWriteSourceControl || isRestoringThreadBranch,
          restoring: isRestoringThreadBranch,
          onRestore: handleRestoreThreadBranchStable,
          onDismiss: () => {
            dismissBranchMismatchForSession(activeBranchMismatchKey);
            setBranchMismatchDismissTick((tick) => tick + 1);
          },
        },
        messages,
      ),
    ];
  })() as ComposerBannerStackItem[];

  if (
    terminalUiLaunchContext !== null &&
    (terminalUiLaunchContext.threadId !== activeThreadId ||
      !terminalUiState.terminalOpen ||
      (activeProjectCwd !== null &&
        projectScriptCwd({
          project: { cwd: activeProjectCwd },
          worktreePath: activeThreadWorktreePath,
        }) === terminalUiLaunchContext.cwd &&
        (activeThreadWorktreePath ?? null) === terminalUiLaunchContext.worktreePath))
  ) {
    setTerminalUiLaunchContext(null);
  }

  const getShortcutContext = (target?: EventTarget | null) => {
    // Each window has its own focus: a thread pop-out's terminal and panel are in its window.
    const activeElement = ownerDocument.activeElement;
    const eventTarget = target === undefined ? activeElement : target;
    return {
      terminalFocus: getTerminalFocusOwner(ownerDocument) !== null,
      terminalOpen: Boolean(terminalUiState.terminalOpen),
      previewFocus: isPreviewFocused(ownerDocument),
      previewOpen: previewPanelOpen,
      rightPanelOpen,
      editableFocus: isEditableFocused(eventTarget),
      modelPickerOpen: composerRef.current?.isModelPickerOpen() ?? false,
      composerFocus:
        activeElement?.getAttribute("data-testid") === "composer-editor" &&
        isInSideChatPane(activeElement) === embedded,
      draftThreadRoute: routeKind === "draft",
      turnRunning: phase === "running" || phase === "connecting",
      composerEmpty: composerShortcutEmpty({
        editingQueuedMessage: queuedRunEdit.isEditing,
        pendingQuestion: pendingUserInputs.length > 0,
        hasNonPromptContent: composerDraftHasNonPromptContent(
          useComposerDraftStore.getState().getComposerDraft(composerDraftTarget),
        ),
        preparingImages: countPreparingComposerImages(composerDraftTargetKey) > 0,
        pendingDraftWork: pendingDraftWork.has(composerDraftTargetKey),
        dictating: composerRef.current?.isVoiceInputActive() ?? false,
        prompt: promptRef.current,
      }),
      composerRequiresModifier: composerRequiresModifier(settings.sendShortcut, promptRef.current),
      isWeb: !isElectron,
      isDesktop: isElectron,
    };
  };
  const getShortcutContextStable = useStableCallback(getShortcutContext);
  const retainedSkillMentions = useAtomValue(serverEnvironment.skillMentionsAtom(environmentId));
  // SCIENT-FORK:START — messages present active Scient skills beside provider-native ones. Until
  // the folder's scan lists the provider's skills, the names kept from its last scan stand in.
  const effectiveSkillNames = new Set(effectiveActiveProviderSkills.map((skill) => skill.name));
  const timelineSkills =
    activeProviderStatus && resolveProviderSkillsForCwd(activeProviderStatus, gitCwd).length === 0
      ? [
          ...effectiveActiveProviderSkills,
          ...resolveProviderMentionSkillsForCwd(
            activeProviderStatus,
            gitCwd,
            retainedSkillMentions,
          ).filter((skill) => !effectiveSkillNames.has(skill.name)),
        ]
      : effectiveActiveProviderSkills;
  // SCIENT-FORK:END
  const threadFindEnabled = isServerThread && serverConfig?.threadFind === true;
  const isThreadFindActive = useThreadFindOpen(activeThreadRef, threadFindEnabled);
  const openThreadFindStable = useStableCallback((threadRef: ScopedThreadRef) => {
    if (threadFindEnabled && scopedThreadKey(threadRef) === activeThreadKey) {
      openThreadFind(activeThreadKey);
    }
  });

  // SCIENT-FORK:START — side-panel tab shortcuts and duplicating a tab (scient/rightPanel)
  const panelTabs = usePanelTabShortcuts({
    threadRef: activeThreadRef,
    panelOpen: rightPanelOpen,
    surfaces: renderedRightPanelSurfaces,
    activeSurface: renderedRightPanelSurface,
    activate: activateRightPanelSurfaceStable,
    addNewTab: addNewTabSurface,
    canOperatePreview,
    browserAvailable,
    runAfterPendingFileSave,
    openPreview,
    addTerminal: addTerminalSurfaceStable,
  });
  // SCIENT-FORK:END
  const runPanelShortcut = useStableCallback((action: string) => {
    if (
      action === "rightPanel.nextTab" ||
      action === "rightPanel.previousTab" ||
      action === "rightPanel.duplicateTab" ||
      action === "rightPanel.toggleFiles"
    )
      panelTabs.shortcuts[action]?.({
        event: new KeyboardEvent("keydown"),
        terminalFocusOwner: null,
      });
  });
  const rightPanelTabsRef = useRef<RightPanelTabsHandle>(null);
  const turnNavigationRef = useRef<TimelineTurnNavigation>(null);
  const closeActiveRightPanelSurfaceStable = useStableCallback(() => {
    if (rightPanelTabsRef.current?.closeSelectedTabs()) return;
    if (activeRightPanelSurface) closeRightPanelSurface(activeRightPanelSurface);
  });

  const findStepRef = useChatShortcuts({
    enabled: activeThreadId !== null && !backgroundThread,
    embedded,
    composerElement: composerOverlayElement,
    keybindings,
    scriptKeybindings,
    getShortcutContext,
    threadFindActive: isThreadFindActive,
    threadFindKey: threadFindEnabled ? activeThreadKey : null,
    composerRef,
    branchToolbarRef,
    closeThreadFind: () => {
      if (activeThreadKey !== null) closeThreadFindIn(activeThreadKey);
      focusComposerStable();
    },
    commands: {
      ...terminalShortcuts,
      ...rightPanelShortcuts,
      ...threadLifecycleShortcuts,
      "rightPanel.close": ({ event }) => {
        if (!activeRightPanelSurface) return false;
        if (!event.repeat) closeActiveRightPanelSurfaceStable();
      },
      "thread.copyReference": ({ event }) => {
        if (!event.repeat) copyActiveThreadReference();
      },
      "thread.previousTurn": ({ event }) =>
        !event.isComposing &&
        event.keyCode !== 229 &&
        turnNavigationRef.current?.step("previous") === true,
      "thread.nextTurn": ({ event }) =>
        !event.isComposing &&
        event.keyCode !== 229 &&
        turnNavigationRef.current?.step("next") === true,
      "chat.find": () => {
        if (!isServerThread || serverConfig?.threadFind !== true || activeThreadKey === null)
          return false;
        openThreadFind(activeThreadKey);
      },
      // SCIENT-FORK:START
      ...panelTabs.shortcuts,
      // SCIENT-FORK:END
      "composer.cycleHost": ({ event }) => {
        if (!canChangeEnvironment) return false;
        if (event.repeat) return;
        const currentId = readPendingEnvironmentChange()?.environmentId ?? environmentId;
        const index = logicalProjectEnvironments.findIndex(
          (env) => env.environmentId === currentId,
        );
        const next = logicalProjectEnvironments[(index + 1) % logicalProjectEnvironments.length];
        if (next) onEnvironmentChangeStable(next.environmentId);
      },
      "composer.branch": ({ event }) => {
        if (!event.repeat) branchToolbarRef.current?.openBranchPicker();
      },
      "composer.previousWorktree": ({ event }) => {
        if (!event.repeat) branchToolbarRef.current?.usePreviousWorktree();
      },
      "thread.steerQueuedMessage": ({ event }) => {
        if (event.isComposing || event.keyCode === 229) return false;
        // Leave Ctrl+Enter to dictation submission on non-Mac platforms.
        if (
          (composerRef.current?.isVoiceInputActive() || hasPresentedActiveVoiceInput()) &&
          event.key === "Enter" &&
          event.ctrlKey &&
          !event.metaKey &&
          !event.shiftKey &&
          !event.altKey &&
          !isMacPlatform(navigator.platform)
        ) {
          return false;
        }
        return steerNextQueuedMessage(event.repeat);
      },
      "thread.editQueuedMessage": ({ event }) =>
        routeKind !== "draft" &&
        // SCIENT-FORK:START — Edit Queued Message takes the latest message wherever the caret is.
        // SCIENT-FORK:END
        queuedRunsControlRef.current?.editLatest(event.repeat) === true,
      "thread.stop": ({ event }) => {
        if (!canInterruptRunningThread) return false;
        // Leave Escape to dictation while it runs.
        if (
          event.key === "Escape" &&
          (composerRef.current?.isVoiceInputActive() ||
            hasPresentedActiveVoiceInput() ||
            backgroundVoiceInput())
        ) {
          return false;
        }
        if (!event.repeat && composerRef.current?.requestStop() !== true) void onInterruptStable();
      },
    },
    fallback: (command) => {
      const scriptId = projectScriptIdFromCommand(command);
      if (!scriptId || !activeProject || !canOperateTerminal) return undefined;
      const script = activeProjectScripts.find((entry) => entry.id === scriptId);
      return script ? () => void runProjectScriptStable(script) : undefined;
    },
  });

  // A focused desktop browser page forwards these chords as menu actions. The page is in the
  // main window, so they are the main chat's.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to desktop bridge menu actions that toggle or close the right panel
  useEffect(() => {
    if (embedded || backgroundThread || poppedOut) return;
    return window.desktopBridge?.onMenuAction((action) => {
      runPanelShortcut(action);
      if (action === "rightPanel.toggle") toggleRightPanelStable();
      else if (action === "rightPanel.toggleMaximized") toggleRightPanelMaximizedStable();
      else if (action === "rightPanel.close") closeActiveRightPanelSurfaceStable();
      else if (action === "thread.copyReference" && !isCommandPaletteOpen()) {
        copyActiveThreadReferenceStable();
      }
    });
  }, [
    embedded,
    backgroundThread,
    poppedOut,
    toggleRightPanelStable,
    toggleRightPanelMaximizedStable,
    closeActiveRightPanelSurfaceStable,
    runPanelShortcut,
    copyActiveThreadReferenceStable,
  ]);

  usePasteToFocusComposer(embedded ? null : activeThreadId, composerRef);
  // A delegated task is a remote thread's subagent.
  const isSubagentThread =
    activeThread?.lineage.relationshipToParent === "subagent" || delegatedFrom !== null;
  // Side chats do not nest or start from subagents, and older servers would fork a listed thread.
  const sideChatsOffered =
    !embedded &&
    // A pop-out shows one conversation.
    !poppedOut &&
    canOperateThread &&
    activeThread?.lineage.sideChat !== true &&
    !isSubagentThread &&
    serverConfig?.environment.capabilities.sideChats === true;
  const readAuxiliaryChatSettings = useStableCallback(() => ({
    runtimeMode,
    modelSelection: composerRef.current?.getSendContext().selectedModelSelection,
  }));
  const sideChat = useSideChat({
    threadRef: sideChatsOffered && isServerThread ? activeThreadRef : null,
    readSettings: readAuxiliaryChatSettings,
    onError: (message) => {
      if (activeThread) setThreadError(activeThread.id, message);
    },
  });
  const citeInSideChat = useCiteInSideChat(activeThreadRef, sideChat.open);
  // An embedded thread's commands run in its host's terminal, which is the host's checkout.
  const runsOutsideHostCheckout =
    embedded && (activeThread?.worktreePath ?? null) !== panelHostWorktreePath;
  // Main-thread surfaces show this reason; `/side` sent anyway gets it as a toast.
  const sideChatDisabledReason =
    activeThread?.lineage.sideChat === true
      ? gt`Side chats cannot start side chats.`
      : isSubagentThread
        ? gt`Subagent threads cannot start side chats.`
        : serverConfig === null
          ? gt`Side chats are not ready yet. Try again in a moment.`
          : serverConfig.environment.capabilities.sideChats !== true
            ? gt`Update this environment's Scient server to use side chats.`
            : poppedOut
              ? gt`Return to the main window to start a side chat.`
              : sideChatsOffered && !isServerThread
                ? gt`Side chats start after the first message.`
                : sideChat.available &&
                    orchestrationV2WorktreePending(
                      activeThread?.worktreePath ?? null,
                      serverProjection?.runs ?? [],
                    )
                  ? gt`Available once the thread's worktree is set up.`
                  : null;
  const openSideChatStable = useStableCallback(() => void sideChat.open());
  // SCIENT-FORK:START — quotes offer a side chat wherever `/side` would start one.
  const sideChatCitation =
    sideChat.available && sideChatDisabledReason === null ? citeInSideChat : null;
  const citeAssistantTextStable = useStableCallback(
    (
      citation: AssistantCitation,
      sourceAnchor: AssistantCitationSourceAnchor | undefined,
      destination: CitationDestination,
    ) => {
      if (destination === "chat") return citeAssistantText(citation, sourceAnchor);
      void citeInSideChat(citation);
      return true;
    },
  );
  // SCIENT-FORK:END
  const openSurfaceInMainView = useOpenSurfaceInMainView(activeThreadRef);
  const sendSideChatStable = useStableCallback(sideChat.open);
  const { onConfirmRevertStable, onRevertTimelineTurnStable } = useTimelineRewind({
    hasProjectWorkspace,
    environmentId,
    routeThreadRef,
    routeThreadKey,
    currentRouteThreadKeyRef,
    serverProjection,
    activeThread,
    timelineMessages,
    phase,
    isSendBusy,
    isRevertingCheckpoint,
    supportsConversationRollback,
    activeEnvironmentUnavailable,
    activeEnvironmentUnavailableLabel,
    promptRef,
    composerRef,
    composerDraftTarget,
    setThreadError,
    // SCIENT-FORK:START
    projectTracksFolders: (activeProject?.trackedFolders?.length ?? 0) > 0,
    // SCIENT-FORK:END
  });
  const canForkInView = !embedded || sideThreadKind === "side-chat";
  const forkEnabled = Boolean(
    activeThread &&
    canRunThreadCommand &&
    canOperateThread &&
    canForkInView &&
    !activeEnvironmentUnavailable,
  );
  const forkTargetAtom = environmentThreadDetails.latestForkTargetAtom(
    forkEnabled ? routeThreadDetailRef : null,
  );
  const canStillFork = useStableCallback(
    (draftKey: string) => forkEnabled && composerDraftTargetKey === draftKey,
  );
  const forkTarget = useAtomValue(forkTargetAtom);
  // SCIENT-FORK:START — Scient forks by message, so an imported conversation, or a fork, forks
  // from its latest reply before its first native turn, though that reply has no run.
  const frozenReplyForkableAtom = environmentThreadDetails.frozenReplyForkableAtom(
    forkEnabled ? routeThreadDetailRef : null,
  );
  const frozenReplyForkable = useAtomValue(frozenReplyForkableAtom);
  // SCIENT-FORK:END
  // SCIENT-FORK:START — while the agent works, `/fork` opens Scient's card for the running turn
  // with its work so far; a shown approval does not hold it back.
  const scientRunningTurnForkable = Boolean(
    activeThread &&
    activeRunningTurnId !== null &&
    pendingUserInputs.length === 0 &&
    !queuedRunEdit.isEditing &&
    canOperateThread &&
    !embedded &&
    !activeEnvironmentUnavailable,
  );
  // SCIENT-FORK:END
  const forkLatest = useStableCallback(async (consumeCommand: () => boolean) => {
    // SCIENT-FORK:START
    if (scientRunningTurnForkable) {
      if (consumeCommand()) onForkConversation();
      return;
    }
    // SCIENT-FORK:END
    const target = await resolveLatestForkTarget(
      appAtomRegistry,
      forkTargetAtom,
      threadEnvironment.loadEarlierHistory,
    );
    if (currentRouteThreadKeyRef.current !== routeThreadKey) return;
    if (
      // SCIENT-FORK:START — the loaded history's latest reply may be a frozen one.
      (!target && !appAtomRegistry.get(frozenReplyForkableAtom)) ||
      // SCIENT-FORK:END
      !canStillFork(composerDraftTargetKey)
    )
      toastManager.add({ type: "info", title: messages(FORK_UNAVAILABLE) });
    // SCIENT-FORK:START — Scient's fork card for the latest response (scient/fork).
    else if (consumeCommand()) onForkConversation();
    // SCIENT-FORK:END
  });
  // SCIENT-FORK:START
  const onForkLatest =
    forkTarget || frozenReplyForkable || scientRunningTurnForkable ? forkLatest : undefined;
  // SCIENT-FORK:END
  const onCompactContext = () => {
    if (
      compactDisabled ||
      composerDraftHasUserContent(
        useComposerDraftStore.getState().getComposerDraft(composerDraftTarget),
      )
    )
      return;
    void sendStandaloneCommand("/compact", gt`Failed to compact context.`);
  };

  const {
    getModelDisabledReason,
    handleRuntimeModeChangeStable,
    onEnvModeChangeStable,
    onProviderModelSelectStable,
    onStartFromOriginChange,
    openProviderSetupStable,
  } = useComposerSelection({
    environmentId,
    composerDraftTarget,
    draftThread,
    activeThread,
    activeRuntime,
    activeProjectSettings,
    settings,
    providerStatuses,
    lockedProvider,
    supportsProviderSwitchingViaHandoff,
    multipleModelSelections,
    runtimeMode,
    isLocalDraftThread,
    canOverrideServerThreadEnvMode,
    setPendingServerThreadEnvModeEntry,
    setPendingServerThreadStartFromOriginByThreadId,
    scheduleComposerFocus: scheduleComposerFocusStable,
  });
  const { onSend } = useComposerSend({
    serverProjection,
    hasHeldQueuedRuns,
    captureSendReadingPosition,
    frameSubmittedMessage,
    environmentId,
    workspaceMissing: missingWorkspace !== null,
    routeThreadKey,
    currentRouteThreadKeyRef,
    draftId,
    draftThread,
    activeThread,
    activeThreadKey,
    activeThreadBranch,
    activeProject,
    activeProjectIsScratch,
    activeProjectDefaultModelSelection,
    activeMessageCount,
    isServerThread,
    isLocalDraftThread,
    isGitRepo,
    knownIsGitRepo,
    phase,
    sendEnvMode,
    worktreeRepositories,
    startFromOrigin,
    localCheckoutBranchMismatch,
    logicalProjectEnvironments,
    providerInstanceEntries,
    composerRef,
    composerDraftTarget,
    promptRef,
    feedbackUploadsInFlightRef,
    queuedRunEdit,
    isRevertingCheckpoint,
    threadDetailLoading,
    activeEnvironmentUnavailable,
    isSendBusy,
    sendQueuesBehindSetup,
    isDraftHeroState,
    panelAnimationsActive,
    panelAnimationDurationMs,
    keepFullHistory,
    freshSessionAvailable: freshSessionCommandAvailable,
    onForkLatest,
    resumeCompactionTokens,
    usageLimitsKey,
    usageLimitsOffered,
    openUsageLimits,
    clearUsageLimitsFor,
    needsLoadBalancing,
    loadBalancing,
    refreshBeforeSend,
    readPendingEnvironmentChange,
    pendingApprovals,
    respondingRequestIds,
    activePendingUserInput,
    onAdvanceActivePendingUserInput,
    onRespondToApproval: onRespondToApprovalStable,
    beginLocalDispatch,
    resetLocalDispatch,
    beginWorktreeSetup,
    captureDraftHeroComposerRect,
    setDockedDraftHeroThreadKey,
    setSetupQueueSendThreadKey,
    setOptimisticUserMessages,
    optimisticBlobPreviews: {
      track: (message) => optimisticBlobPreviews.track(threadId, message),
      release: (message) => optimisticBlobPreviews.release(threadId, message),
    },
    setFeedbackSubmissionsByThreadKey,
    setThreadError,
    setKeepFullHistory,
    acknowledgeActiveThreadWoke,
    onSideChat: sideChat.available ? sendSideChatStable : undefined,
    sideChatDisabledReason,
    handleNewThreadInActiveProject,
    persistThreadSettingsForNextTurn,
    linkCheckoutPullRequest,
  });

  const onWorktreeSetupWorkLocally = () => {
    if (!worktreeSetup || worktreeSetup.phase !== "running" || !draftId) {
      return;
    }
    void cancelWorktreeSetup().then((cancelled) => {
      if (cancelled) setWorkLocallyResendDraftId(draftId);
    });
  };
  const onWorktreeSetupWorkLocallyStable = useStableCallback(onWorktreeSetupWorkLocally);
  const onComposerSendStable = onSend;
  const sendPreviewAnnotationStable = useStableCallback(
    (annotation: PreviewAnnotationPayload, image: ComposerImageAttachment | null) => {
      void onSend(undefined, "auto", "foreground", { annotation, image });
    },
  );
  const onComposerResumeStable = useStableCallback(onResume);
  const onComposerCompactContextStable = useStableCallback(onCompactContext);
  // Rebuilt on every item update but only read from key handlers, so the composer can skip those.
  const readPromptHistoryStable = useStableCallback(readPromptHistory);
  // SCIENT-FORK:START — the reading end owns scrolling; pending guest messages do not follow.
  const pendingGuestMessageCount =
    serverProjection?.thread.guestShare?.messages.filter((message) => message.status === "pending")
      .length ?? 0;
  // SCIENT-FORK:END

  const onExpandTimelineImage = (preview: ExpandedImagePreview) => {
    openExpandedImagePreview(routeThreadKey, preview, true);
  };
  const onExpandTimelineImageStable = useStableCallback(onExpandTimelineImage);
  const onExpandDraftImage = useStableCallback((preview: ExpandedImagePreview) => {
    openExpandedImagePreview(routeThreadKey, preview);
  });
  const canAttachPreviewFile =
    canOperateThread &&
    supportsAttachmentUploads &&
    !isProviderSubagent &&
    activeThreadRef !== null;
  const onAttachPreviewFile = useStableCallback(async (readFile: () => Promise<File>) => {
    const composer = composerRef.current;
    if (!canAttachPreviewFile || !composer?.acceptsNewAttachments) return;
    const draftKey = composer.getAttachmentTargetKey();
    // Claims the clicked draft so it cannot be sent or stashed while the file is read.
    pendingDraftWork.begin(draftKey);
    let staged = false;
    const attach = async () => {
      const file = await readFile();
      if (
        currentRouteThreadKeyRef.current !== routeThreadKey ||
        composerRef.current?.getAttachmentTargetKey() !== draftKey ||
        !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)
      )
        return;
      const staging = composerRef.current?.attachFilesToThread(routeThreadRef, [file], {
        focus: false,
        reservedDraftKey: draftKey,
      });
      if (staging) {
        staged = await staging;
        return;
      }
      toastManager.add({
        type: "error",
        title: gt`Unable to add to chat`,
        description: gt`The chat isn't ready to accept input right now.`,
      });
    };
    // A .finally() call, since the React Compiler cannot compile try/finally.
    await attach()
      .catch((error: unknown) => {
        if (
          currentRouteThreadKeyRef.current !== routeThreadKey ||
          composerRef.current?.getAttachmentTargetKey() !== draftKey
        )
          return;
        toastManager.add({
          type: "error",
          title: gt`Unable to add to chat`,
          description: thrownErrorMessage(error, messages) ?? gt`The attachment is unavailable.`,
        });
      })
      .finally(() => {
        if (!staged) invalidatePendingSubmit(draftKey);
        pendingDraftWork.end(draftKey);
      });
  });
  const steerShortcuts = effectiveShortcutsForCommand(keybindings, "thread.steerQueuedMessage", {
    context: { terminalFocus: false },
  });
  const steerShortcut =
    (steerShortcuts[0]?.key === "enter" &&
    steerShortcuts[0].modKey &&
    steerShortcuts[0].shiftKey &&
    !steerShortcuts[0].altKey &&
    !steerShortcuts[0].ctrlKey &&
    !steerShortcuts[0].metaKey
      ? steerShortcuts.find(
          (shortcut) =>
            shortcut.key === "enter" &&
            shortcut.ctrlKey &&
            !shortcut.metaKey &&
            !shortcut.shiftKey &&
            !shortcut.altKey,
        )
      : undefined) ??
    steerShortcuts[0] ??
    null;
  const queuedRunsControl =
    isServerThread && activeThread ? (
      <>
        <QueuedRunsControl
          ref={queuedRunsControlRef}
          canOperateThread={canOperateThread}
          steerShortcut={steerShortcut}
          editShortcutLabel={shortcutLabelForCommand(keybindings, "thread.editQueuedMessage", {
            context: { composerFocus: true },
          })}
          environmentId={activeThread.environmentId}
          threadId={activeThread.id}
          optimisticMessages={optimisticUserMessages}
          // SCIENT-FORK: saved pre-native queue work that needs recovery says so in the queue.
          error={legacyQueueRecoveryError}
          editingRunId={queuedRunEdit.editingRunId}
          isSavingEdit={queuedRunEdit.isSaving}
          workspaceMissing={missingWorkspace !== null}
          editBlockedReason={queuedRunEditBlockedReason(
            { openQuestionCount: pendingUserInputs.length },
            messages,
          )}
          onEditQueuedRun={queuedRunEdit.beginEdit}
          onCancelEdit={queuedRunEdit.cancelEdit}
          timestampFormat={timestampFormat}
          onOpenThread={onOpenRelatedThreadStable}
          onImageExpand={onExpandDraftImage}
        />
      </>
    ) : null;

  const resendAfterWorkLocallyStable = useStableCallback(() => {
    setWorkLocallyResendDraftId(null);
    void onComposerSendStable();
  });
  const workLocallyResendReady =
    workLocallyResendDraftId !== null &&
    workLocallyResendDraftId === draftId &&
    isLocalDraftThread &&
    !isSendBusy &&
    !isRevertingCheckpoint &&
    !threadDetailLoading &&
    clientSettingsHydrated &&
    !needsLoadBalancing &&
    !activeEnvironmentUnavailable &&
    !activePendingUserInput &&
    !feedbackUploading;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- switches the draft to local mode, then resends the waiting message once sending is idle
  useEffect(() => {
    if (
      !workLocallyResendReady ||
      sendInFlightRef.current ||
      feedbackUploadsInFlightRef.current.has(routeThreadKey)
    ) {
      return;
    }
    if (sendEnvMode !== "local") {
      setDraftThreadContext(composerDraftTarget, {
        envMode: "local",
        startFromOrigin: false,
        workspaceExplicit: true,
      });
      return;
    }
    resendAfterWorkLocallyStable();
  }, [
    composerDraftTarget,
    feedbackUploadsInFlightRef,
    resendAfterWorkLocallyStable,
    sendInFlightRef,
    routeThreadKey,
    sendEnvMode,
    setDraftThreadContext,
    workLocallyResendReady,
  ]);

  // SCIENT-FORK:START — timeline row fork actions.
  const { onForkAssistantMessage, onForkUserMessage, onForkFromRun } = createForkMessageCommands({
    activeThreadId,
    activeThreadEnvironmentId,
    setForkCommandTarget,
    activeRunningTurnId,
    readTimelineEntries: readLiveTimelineEntries,
  });
  const onForkFromRunStable = useStableCallback(onForkFromRun);
  // SCIENT-FORK:END
  // SCIENT-FORK: a landing fork hides its sync status until its rows are positioned.
  const shownThreadSyncPhase =
    activeEnvironmentUnavailable || forkLandingReveal.syncStatusHidden
      ? null
      : delayedThreadSyncPhase;
  const hasThreadNow = attentionNow !== null || workNow !== null || goalNow !== null;
  const queuedRunCount = serverProjection ? getUserQueuedThreadRuns(serverProjection).length : 0;
  // The queue control is mounted for every server thread but joins the footer only while it shows
  // something, by its own rule: an optimistic message stops counting once the server has it.
  const hasQueuedTurns =
    queuedRunCount > 0 ||
    optimisticUserMessages.some(
      (message) =>
        // SCIENT-FORK: admission previews wait in the queue until the receipt places them.
        (message.inputIntent === "queued_turn" || message.queueAdmission !== undefined) &&
        !serverProjection?.messages.some((committed) => committed.id === message.id),
    ) ||
    // SCIENT-FORK: queue notices show without queued rows.
    legacyQueueRecoveryError !== null;
  const threadOwesWorkStable = useStableCallback(
    () => hasQueuedTurns || backgroundWorkHoldsCompletion(pendingBackgroundTasks),
  );
  const scrollToEndSummary =
    [
      childInputNow?.waitingLabel ?? null,
      queuedRunCount === 0
        ? null
        : gt`${plural(
            { count: queuedRunCount },
            {
              one: gtPart`${{ count: queuedRunCount }} queued`,
              other: gtPart`${{ count: queuedRunCount }} queued`,
            },
          )}`,
    ]
      .filter((part) => part !== null)
      .join(" · ") || null;
  // The end of the timeline holds the thread's present and next turns: what it is doing now,
  // its lifecycle status, guest messages awaiting you, then your queued messages.
  const timelineFooter =
    !mergeBackPending &&
    !hasThreadNow &&
    threadStatusLine === null &&
    pendingGuestMessageCount === 0 &&
    // SCIENT-FORK:START — Scient Accounts: sign-ins waiting for the user.
    accountHandoffs.handoffs.length === 0 &&
    // SCIENT-FORK:END
    !hasQueuedTurns &&
    missingWorkspace === null ? (
      pendingHandoff
    ) : (
      <>
        {pendingHandoff}
        {mergeBackPending ? (
          <div className="chat-content-lane">
            <PendingMergeBackRow />
          </div>
        ) : null}
        <ThreadNow key={routeThreadKey} attention={attentionNow} work={workNow} goal={goalNow} />
        {/* SCIENT-FORK:START — Scient Accounts: sign-ins waiting for the user. */}
        {activeThread ? (
          <ThreadAccountHandoffs
            environmentId={activeThread.environmentId}
            handoffs={accountHandoffs.handoffs}
            canWrite={accountHandoffs.canWrite}
            panelTabId={
              rightPanelOpen &&
              rightPanelContentShown &&
              // PreviewPanel's own condition: without these it shows a message, not the page.
              canOperatePreview &&
              browserAvailable &&
              renderedRightPanelSurface?.kind === "preview"
                ? renderedRightPanelSurface.resourceId
                : null
            }
          />
        ) : null}
        {/* SCIENT-FORK:END */}
        {threadStatusLine}
        {pendingGuestMessageCount > 0 && isServerThread && activeThread ? (
          <GuestPendingMessages
            threadRef={scopeThreadRef(activeThread.environmentId, activeThread.id)}
            onImageExpand={onExpandTimelineImageStable}
            onFileOpen={openFileAttachmentStable}
          />
        ) : null}
        {/* SCIENT-FORK: the queue's element, for chat/queuedRunsInView.ts. */}
        {hasQueuedTurns ? <div ref={setQueuedRunsElement}>{queuedRunsControl}</div> : null}
        {missingWorkspace !== null && activeThreadRef !== null ? (
          <MissingWorkspaceWarning
            thread={activeThreadRef}
            {...missingWorkspace}
            checking={workspaceRecovery.isPending}
            onCheck={workspaceRecovery.refresh}
          />
        ) : null}
      </>
    );
  const pendingSidebarFileDrops = useSidebarPendingFileDropStore((state) => state.pending);
  const consumePendingFileDrop = useSidebarPendingFileDropStore(
    (state) => state.consumePendingFileDrop,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands pending sidebar file drops to the composer's imperative API once it mounts
  useEffect(() => {
    if (pendingSidebarFileDrops.length === 0) return;
    if (
      !pendingSidebarFileDrops.some((drop) =>
        isSameFileDropTarget(composerDraftTarget, drop.target),
      )
    ) {
      return;
    }
    if (!activeThread) return;
    if (!composerRef.current) {
      const raf = window.requestAnimationFrame(() => {
        if (!composerRef.current) return;
        const files = consumePendingFileDrop(composerDraftTarget);
        if (files !== null) composerRef.current?.addDroppedFiles(files);
      });
      return () => window.cancelAnimationFrame(raf);
    }
    const files = consumePendingFileDrop(composerDraftTarget);
    if (files !== null) composerRef.current.addDroppedFiles(files);
  }, [
    activeThread,
    composerDraftTarget,
    composerRef,
    consumePendingFileDrop,
    pendingSidebarFileDrops,
  ]);

  const addDroppedFilesToComposer = useStableCallback(
    (files: Parameters<ChatComposerHandle["addDroppedFiles"]>[0]) =>
      composerRef.current?.addDroppedFiles(files),
  );
  const addDroppedFoldersToComposer = useStableCallback(
    (folders: Parameters<ChatComposerHandle["addDroppedFolders"]>[0]) =>
      composerRef.current?.addDroppedFolders(folders),
  );
  const handleUnreadyDroppedImages = () => {
    if (activeThreadId) {
      setThreadError(
        activeThreadId,
        messages(msg("The pasted image has not finished copying. Paste again in a moment.")),
      );
    }
  };
  const handleUnreadyDroppedImagesStable = useStableCallback(handleUnreadyDroppedImages);
  // Above the early return, where React Compiler can cache it for the side chat pane.
  const sideChatParentPanel = {
    hostRef: scopeThreadRef(environmentId, threadId),
    openToolDiff: onOpenToolDiffStable,
    runShellCommand: runShellCommandStable,
  };

  if (!activeThread) {
    // SCIENT-FORK: a landing fork's shell is on its way; the pane stays plain meanwhile.
    return forkLanding.pending || embedded ? null : <NoActiveThreadState />;
  }

  const revealRecordingComposer = () => {
    if (!activeThreadRef) return;
    const panel = useRightPanelStore.getState();
    panel.consumeMaximizeRequest(routeThreadRef);
    panel.setMaximized(activeThreadRef, false);
    // Keep the tab available without a modal sheet covering the composer.
    if (!recordingSplitFits) panel.close(activeThreadRef);
    scheduleComposerFocusStable();
  };

  // SCIENT-FORK:START — Keep the shared file panel mounted behind Scient tabs.
  const scientPanelContent = activeThreadRef ? (
    renderedRightPanelSurface?.id === "scient:podcast" ? (
      rightPanelOpen && activeRightPanelSurface?.id === "scient:podcast" ? (
        <Suspense fallback={null}>
          <ThreadPodcastPanel
            key={activeThreadKey}
            cwd={activeWorkspaceRoot}
            project={activeProject}
            threadRef={activeThreadRef}
            collection={
              renderedRightPanelSurface.kind === "scient" &&
              renderedRightPanelSurface.module === "podcast"
                ? renderedRightPanelSurface.collection
                : undefined
            }
            onOpenFile={openFileSurfaceStable}
            chatModel={composerSelectedModelSelection ?? activeThread?.modelSelection}
            onDraftPrompt={draftPodcastPromptInChat}
          />
        </Suspense>
      ) : null
    ) : renderedRightPanelSurface?.kind === "scient" ? (
      <ScientRightPanelContent
        surface={renderedRightPanelSurface}
        activeThreadRef={activeThreadRef}
        activeThread={activeThread}
        activeProject={activeProject}
        activeProjectIsScratch={activeProjectIsScratch}
        activeWorkspaceRoot={activeWorkspaceRoot}
        availableEditors={availableEditors}
        keybindings={keybindings}
        closeRightPanelSurface={closeRightPanelSurface}
        openScientSourcePdf={openScientSourcePdf}
        onRevealRecordingComposer={revealRecordingComposer}
        openFileSourceSurface={openFileSourceSurface}
      />
    ) : null
  ) : null;
  const rightPanelContent = activeThreadRef ? (
    <>
      {scientPanelContent}
      {/* SCIENT-FORK:END */}
      <ThreadRightPanelSurfaceContent
        serverThreadRef={routeKind === "server" ? routeThreadRef : null}
        surface={renderedRightPanelSurface?.kind === "scient" ? null : renderedRightPanelSurface} // SCIENT-FORK
        surfaces={renderedRightPanelSurfaces}
        activeSurfaceId={activeRightPanelSurface?.id ?? null}
        threadRef={activeThreadRef}
        environmentId={activeThread.environmentId}
        visible={rightPanelOpen}
        composerDraftTarget={composerDraftTarget}
        keybindings={keybindings}
        previewScripts={activeProject ? activeProjectScripts : undefined}
        workspace={threadWorkspace}
        filesHead={filesHead}
        getShortcutContext={getShortcutContextStable}
        onSendAnnotation={sendPreviewAnnotationStable}
        onCloseSurface={closeRightPanelSurface}
        sideChatParentPanel={sideChatParentPanel}
        onBackToSubagents={subagentsSurfaceAvailable ? addSubagentsSurfaceStable : undefined}
        onOpenInMainView={openSurfaceInMainView}
        terminal={{
          launchContext: activeTerminalLaunchContext ?? null,
          keybindings,
          onAddTerminalContext: addTerminalContextToDraftStable,
          onSplitTerminal: splitPanelTerminalStable,
          onSplitTerminalVertical: splitPanelTerminalVerticalStable,
          onNewTerminal: addTerminalSurfaceStable,
          onActiveTerminalChange: activatePanelTerminalStable,
          onCloseTerminal: closePanelTerminalStable,
          splitShortcutLabel: splitTerminalShortcutLabel ?? undefined,
          splitVerticalShortcutLabel: splitTerminalVerticalShortcutLabel ?? undefined,
          newShortcutLabel: newTerminalShortcutLabel ?? undefined,
          closeShortcutLabel: closeTerminalShortcutLabel ?? undefined,
        }}
        pullRequest={{
          capabilityKnown: pullRequestsCapabilityKnown,
          supported: supportsPullRequests,
          projectId: activeThread.projectId,
          pullRequests: visiblePullRequests,
          linkedPullRequest: linkedThreadPullRequest,
          branchPullRequest: activeThreadShell?.branchPullRequest ?? activeThread.branchPullRequest,
          onBack:
            pullRequestsSurfaceAvailable && visiblePullRequestCount > 1
              ? addPullRequestsSurfaceStable
              : undefined,
        }}
        issuesSupported={serverConfig?.environment.capabilities.issues === true}
        files={{
          projectId: activeProject?.id,
          projectName: activeProjectName,
          workspaceRoot: activeWorkspaceRoot,
          availableEditors,
          pendingSurfaceIds: pendingFileSurfaceIds,
          onOpenFile: openFileSurfaceStable,
          onAttachFile: canAttachPreviewFile ? onAttachPreviewFile : undefined,
          onPendingChange: handleFilePendingChangeStable,
          // SCIENT-FORK:START — citations, presentation requests, in-place renames and sources.
          scientPanelProps: (surface) =>
            scientFilePanelProps(surface, {
              projectName: activeProjectName,
              workspaceRoot: activeWorkspaceRoot,
              onCiteFile: (citation, anchor, destination) => {
                if (destination === "side-chat") {
                  void citeInSideChat(citation);
                  return true;
                }
                return composerRef.current?.citeText(citation, anchor) ?? false;
              },
              // A rename carries the tab's Back and Forward history with it.
              onFileRenamed: (fromPath, toPath) => renameFileTab(activeThreadRef, fromPath, toPath),
              onFileMoved: (fromPath, toPath) =>
                renameFileTab(activeThreadRef, fromPath, toPath, { keepState: true }),
              onOpenFileSource: openFileSourceSurface,
              onHtmlPresentationRequestHandled: handleHtmlPresentationRequestHandled,
              onLatexPresentationRequestHandled: handleLatexPresentationRequestHandled,
            }),
          // SCIENT-FORK:END
        }}
      />
    </> // SCIENT-FORK
  ) : null;
  const panelToggleControlProps = {
    terminalAvailable: activeProject !== null,
    terminalOpen: terminalUiState.terminalOpen,
    terminalShortcutLabel: shortcutLabelForCommand(keybindings, "terminal.toggle"),
    threadPanelOpen,
    threadPanelPresentation,
    threadPanelPopoverHandle,
    threadPanelShortcutLabel: shortcutLabelForCommand(keybindings, "threadPanel.toggle"),
    rightPanelAvailable: activeProject !== null,
    rightPanelOpen,
    rightPanelShortcutLabel: shortcutLabelForCommand(keybindings, "rightPanel.toggle"),
    onToggleTerminal: toggleTerminalVisibilityStable,
    onToggleThreadPanel: toggleThreadPanelStable,
    onToggleRightPanel: toggleRightPanelStable,
  } satisfies PanelLayoutControlsProps;
  const rightPanelMaximizeShortcutLabel = shortcutLabelForCommand(
    keybindings,
    "rightPanel.toggleMaximized",
  );
  const panelToggleControls = (
    <PanelLayoutControls
      {...panelToggleControlProps}
      showThreadPanelControl={!inlineRightPanelOwnsTitleBar}
    />
  );
  const threadPanelHeaderControl = <ThreadPanelHeaderControl {...panelToggleControlProps} />;
  const panelLayoutControls = (
    <WorkspaceTitlebarControls
      showMaximizeControl={!shouldUsePlanSidebarSheet}
      rightPanelOpen={rightPanelOpen}
      animationsActive={panelAnimationsActive}
      maximized={rightPanelMaximized}
      onToggleMaximized={toggleRightPanelMaximizedStable}
      maximizeShortcutLabel={rightPanelMaximizeShortcutLabel}
    >
      {panelToggleControls}
    </WorkspaceTitlebarControls>
  );
  const workspaceFileDropHandlers = makeWorkspaceFileDropHandlers({
    setDragActive: setIsWorkspaceFileDragActive,
    addFiles: addDroppedFilesToComposer,
    addFolders: addDroppedFoldersToComposer,
    onUnreadyImages: handleUnreadyDroppedImagesStable,
  });

  // The details fragment's compiler cache depends on these values instead of the whole thread.
  const {
    environmentId: detailsEnvironmentId,
    id: detailsThreadId,
    projectId: detailsProjectId,
    worktreePath: detailsWorktreePath,
  } = activeThread;
  const detailsTaskList = embedded ? null : findLatestTaskList(serverProjection);

  const content = (
    <div
      ref={setWorkspaceLayoutElement}
      className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden bg-background"
    >
      {/* SCIENT-FORK:START — the restored workspace confirms an update restart. */}
      <DesktopWorkspaceReadiness
        environmentId={environmentId}
        initialized={
          !embedded &&
          activeProject !== null &&
          activeThread !== undefined &&
          !threadDetailLoading &&
          (!isServerThread || serverProjection !== null)
        }
        projectRestored={activeProject !== null}
        projectId={activeProject?.id ?? null}
      />
      {/* SCIENT-FORK:END */}
      <ThreadAnswerAcknowledgement threadRef={routeThreadDetailRef} />
      {embedded ? null : (
        <DeviceSetupDialogHost threadKey={activeThreadKey} threadRef={activeThreadRef} />
      )}
      {rightPanelControlsAtRoot && !embedded ? panelLayoutControls : null}
      <div
        className={cn(
          "flex min-h-0 min-w-0 flex-col overflow-x-hidden",
          rightPanelMaximized ? "w-0 flex-none" : "flex-1",
        )}
        data-chat-column-maximized-away={rightPanelMaximized ? "true" : "false"}
        data-chat-column
        style={
          {
            "--chat-header-height": embedded ? "0px" : "var(--workspace-topbar-height)",
          } as CSSProperties
        }
        inert={rightPanelMaximized}
        onMouseUp={preventMiddleClickPasteOutsideEditable}
      >
        {embedded ? null : (
          <header
            ref={threadPanelPopoverAnchorRef}
            data-chat-header
            className={cn(
              "relative bg-background [[data-panel-animations=true]_&]:motion-safe:transition-[padding-inline-start] [[data-panel-animations=true]_&]:motion-safe:duration-(--panel-animation-duration) [[data-panel-animations=true]_&]:motion-safe:ease-out",
              isElectron
                ? cn(
                    "drag-region flex h-[var(--workspace-topbar-height)] min-h-[var(--workspace-topbar-height)] shrink-0 items-center px-3 sm:px-5",
                    reserveTitleBarControlInset &&
                      !inlineRightPanelOwnsTitleBar &&
                      "window-controls-end:pe-(--workspace-native-controls-inset)",
                  )
                : "flex h-[var(--workspace-topbar-height)] min-h-[var(--workspace-topbar-height)] shrink-0 items-center ps-(--workspace-gutter-start) pe-(--workspace-gutter-end)",
              COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS,
            )}
          >
            {isElectron && rightPanelControlsAtRoot ? (
              <span
                aria-hidden
                className="pointer-events-none fixed top-[var(--workspace-controls-top)] end-[var(--workspace-controls-end)] h-[var(--workspace-topbar-height)] w-28 [-webkit-app-region:no-drag]"
              />
            ) : null}
            {!rightPanelControlsAtRoot && !rightPanelControlsInPanel ? panelLayoutControls : null}
            {inlineRightPanelOwnsTitleBar ? threadPanelHeaderControl : null}
            <ChatHeader
              activeThreadEnvironmentId={activeThread.environmentId}
              activeThreadId={activeThread.id}
              conversationImport={
                activeServerThread?.source.conversationImport ??
                activeServerThread?.source.forkLineage?.sourceImport ??
                null
              }
              importSessionStarted={activeServerThread?.activeProviderThreadId != null}
              isServerThread={isServerThread}
              activeThreadTitle={activeThread.title}
              activeThreadLinkOrigin={
                activeThreadShell?.linkOrigin == null
                  ? null
                  : (originEnvironmentLabel ?? activeThreadShell.linkOrigin.label)
              }
              activeProject={activeProject ?? null}
              originTitle={originLink?.title ?? null}
              originDescription={originLink?.description ?? null}
              onOpenOrigin={openOriginStable}
              originThreadEnvironmentId={originRef?.environmentId}
              originThreadId={originRef?.threadId}
              rightPanelOpen={inlineRightPanelOwnsTitleBar}
              // A pop-out is pinned to its thread, so its project is a label there.
              {...(poppedOut ? {} : { onNewThreadInProject: handleNewThreadInActiveProjectStable })}
              {...(activeDraftLogicalProjectKey
                ? { onOpenProjectSettings: handleOpenDraftProjectSettingsStable }
                : {})}
              {...(threadFindEnabled ? { onFindInThread: openThreadFindStable } : {})}
            />
          </header>
        )}

        <div className="relative flex min-h-0 min-w-0 flex-1">
          <ThreadFindCanvas
            findOptions={{
              skills: timelineSkills,
              progressive: serverConfig?.threadFindProgressive === true,
              serverSkills: serverConfig?.threadFindServerSkills === true,
              providerInstanceId: activeProviderInstanceId,
              thread: activeThreadRef,
              enabled: threadFindEnabled,
            }}
            store={chatCanvasStore}
            rightPanelOpen={rightPanelOpen}
            threadRef={detailsCardThread}
            preview={canvasPreview}
            detailsCardTopInset={isThreadFindActive ? THREAD_FIND_BAR_RESERVED_HEIGHT : 0}
            composerOverlayElement={isDraftHeroState ? null : composerOverlayElement}
            data-chat-workspace-drop-target="true"
            onDragEnter={workspaceFileDropHandlers.onDragEnter}
            onDragOver={workspaceFileDropHandlers.onDragOver}
            onDragLeave={workspaceFileDropHandlers.onDragLeave}
            onDrop={workspaceFileDropHandlers.onDrop}
          >
            <ThreadFind stepRef={findStepRef} onClose={focusComposerStable} />
            {isWorkspaceFileDragActive ? <WorkspaceFileDropOverlay /> : null}
            <ChatBannerLane
              environmentId={activeThread.environmentId}
              providerStatus={visibleProviderStatus}
              providerStatusDismissalKey={providerStatusDismissalKey}
              onOpenProviderSetup={openProviderSetupStable}
              threadId={activeThread.id}
              threadError={
                workspaceError && threadErrorIsServerRuntimeError ? null : timelineThreadError
              }
              threadErrorClass={
                threadErrorIsServerRuntimeError ? (serverRuntime?.lastErrorClass ?? null) : null
              }
              threadErrorCode={
                threadErrorIsServerRuntimeError ? (serverRuntime?.lastErrorCode ?? null) : null
              }
              // SCIENT-FORK: feedback uses this desktop's analytics installation only.
              failedRunId={
                threadErrorIsServerRuntimeError &&
                activeThread.environmentId === primaryEnvironment?.environmentId
                  ? (serverRuntime?.lastErrorRunId ?? null)
                  : null
              }
              threadErrorBannerKey={threadErrorBannerKey}
              setThreadError={setThreadError}
              setThreadErrorBannerDismissTick={setThreadErrorBannerDismissTick}
            />
            <div
              {...conversationArea}
              onPointerDownCapture={(event) => {
                if (!event.isPrimary || event.button !== 0) return;
                lockSelectionDuringTimelineDrag(composerOverlayElement, view);
              }}
              // SCIENT-FORK:START — a fork landing stays inert and hidden until it is positioned.
              inert={forkLanding.pending}
              className={cn(
                "relative flex min-h-0 flex-1 flex-col bg-background",
                forkLandingReveal.messagesClassName,
              )}
              // SCIENT-FORK:END
            >
              <ThreadWorkspaceMutationIdProvider workspace={threadWorkspace}>
                <ThreadTimeline
                  turnNavigationRef={turnNavigationRef}
                  pendingApprovals={pendingApprovals}
                  heldApprovalRequestIds={heldApprovalRequestIds}
                  respondingRequestIds={respondingRequestIds}
                  onRespondToApproval={onRespondToApprovalStable}
                  canOperateThread={canOperateThread}
                  // SCIENT-FORK:START — agent-spawn rows.
                  agentPanelModel={agentPanelModel}
                  onOpenSubagents={
                    subagentsSurfaceAvailable ? addSubagentsSurfaceStable : undefined
                  }
                  // SCIENT-FORK:END
                  threadDetailRef={routeThreadDetailRef}
                  entriesInput={timelineEntriesInput}
                  draftEntries={isServerThread ? null : draftTimelineEntries}
                  activeThreadKey={activeThreadKey}
                  syncing={threadSyncPhase !== null}
                  detailLoading={threadDetailLoading}
                  citationRequest={citationRequest}
                  citationHistory={citationHistory}
                  onCiteAssistantText={citeAssistantTextStable}
                  getShortcutContext={getShortcutContextStable}
                  onReplyToResponse={replyToResponseStable}
                  {...(activeProject && !runsOutsideHostCheckout
                    ? { onRunShellCommand: parentPanel?.runShellCommand ?? runShellCommandStable }
                    : {})}
                  // SCIENT-FORK:START — the working row waits for the sent prompt and its run's start.
                  isWorking={timelineWorking}
                  // SCIENT-FORK:END
                  runlessWorkActive={runlessWorkStartedAt !== null}
                  isCompacting={isCompacting}
                  awaitingUser={
                    activePendingApproval !== null
                      ? "approval"
                      : activePendingUserInput !== null ||
                          // A secret request has no runtime request; the shell carries it.
                          activeThreadShell?.hasPendingUserInput === true
                        ? "input"
                        : null
                  }
                  awaitingRequestId={
                    activePendingApproval?.requestId ?? activePendingUserInput?.requestId ?? null
                  }
                  activeTurnStartedAt={activeWorkStartedAt}
                  providerStartingLabel={
                    providerStartingRun?.providerStartingLabelMsg
                      ? messages(providerStartingRun.providerStartingLabelMsg)
                      : null
                  }
                  providerStarting={
                    providerStartingRun?.providerStartingLabelMsg
                      ? (providerStartingRun.providerStarting ?? null)
                      : null
                  }
                  worktreeSetup={worktreeSetup}
                  onCancelWorktreeSetup={onCancelWorktreeSetupStable}
                  retryableWorkspacePreparationRunIds={retryableWorkspacePreparationRunIds}
                  onRetryWorkspacePreparation={onRetryWorkspacePreparationStable}
                  {...(draftId
                    ? { onWorktreeSetupWorkLocally: onWorktreeSetupWorkLocallyStable }
                    : {})}
                  {...(onOpenWorktreeSetupTerminal ? { onOpenWorktreeSetupTerminal } : {})}
                  isPreparingWorktree={isPreparingWorktree}
                  footer={timelineFooter}
                  footerStatus={
                    shownThreadSyncPhase === null ? null : (
                      <ThreadSyncStatus phase={shownThreadSyncPhase} loadError={threadLoadError} />
                    )
                  }
                  listRef={legendListRef}
                  runs={serverProjection?.runs ?? []}
                  latestRun={activeActivityRun}
                  announcedRun={announcedRun(activeActivityRun, serverProjection?.runs ?? [])}
                  // The detail's own run: activeLatestRun falls back to the shell's run while the
                  // detail loads, which would make that incomplete frame look current.
                  detailBehindShell={isDetailBehindShell(
                    serverLatestRun,
                    activeThreadShell?.latestRun ?? null,
                  )}
                  runningRunId={activeRunningTurnId}
                  turnDiffSummaries={turnDiffSummaries}
                  activeThreadEnvironmentId={
                    displayedThreadRef?.environmentId ?? activeThread.environmentId
                  }
                  routeThreadKey={displayedTimelineKey}
                  displayThreadKey={displayedTimelineKey}
                  announceTurnStatus={!isProviderSubagent}
                  onOpenToolDiff={parentPanel?.openToolDiff ?? onOpenToolDiffStable}
                  {...(canForkInView ? { onForkFromRun: onForkFromRunStable } : {})}
                  onOpenThread={onOpenRelatedThreadStable}
                  subagentRequests={subagentRequests}
                  parentThreadLink={timelineOriginLink}
                  workflowOpening={workflowOpening}
                  supportsConversationRollback={supportsConversationRollback}
                  threadStartCheckpointAvailable={threadStartCheckpointAvailable}
                  availableRevertTurnCounts={availableRevertTurnCounts}
                  onRevertToTurnCount={onRevertTimelineTurnStable}
                  onUseArtifactTemplate={insertArtifactTemplateStable}
                  onSendAppMessage={sendAppMessageStable}
                  // A fork being prepared copies this history: no rewinding until it is done.
                  isRevertingCheckpoint={isRevertingCheckpoint || isForkingThread}
                  // SCIENT-FORK:START — conversation fork actions.
                  hasForkBaseline={hasForkBaseline}
                  forkOriginThreadId={forkOriginThreadId}
                  forkBaselineAssistantMessageId={forkBaselineAssistantMessageId}
                  onForkAssistantMessage={onForkAssistantMessage}
                  onForkUserMessage={onForkUserMessage}
                  // SCIENT-FORK:END
                  onImageExpand={onExpandTimelineImageStable}
                  onFileOpen={openFileAttachmentStable}
                  onFileDownload={downloadFileAttachmentStable}
                  markdownCwd={gitCwd ?? undefined}
                  resolvedTheme={resolvedTheme}
                  timestampFormat={timestampFormat}
                  workspaceRoot={activeWorkspaceRoot}
                  skills={timelineSkills}
                  anchorMessageId={timelineAnchorMessageId}
                  onAnchorReady={onTimelineAnchorReadyStable}
                  onAnchorSizeChanged={onTimelineAnchorSizeChangedStable}
                  contentInsetEndAdjustment={composerTimelineInset}
                  // SCIENT-FORK:START — no live-follow flag (the reading follow moves the view);
                  // placement in flight, the send follow (chat/responseFollow.ts) and releasing
                  // unused reserved room.
                  timelinePositioningPending={timelinePositioningPending}
                  readingFollowPromptId={responseFollow.promptId}
                  responseFollow={responseFollow.timeline}
                  onReleaseUnusedAnchor={releaseUnusedTimelineAnchor}
                  // SCIENT-FORK:END
                  onIsAtEndChange={onIsAtEndChange}
                  // SCIENT-FORK:START — the unread count below, for the Scroll to end control.
                  onActionsBelowChange={setAnswerActionsHiddenBelow}
                  onUnreadBelowChange={setUnreadBelowCount}
                  // SCIENT-FORK:END
                  onViewportAttach={attachTimelineViewport}
                  // SCIENT-FORK:START
                  onPositionedThreadKeyChange={forkLandingReveal.onPositionedThreadKeyChange}
                  // SCIENT-FORK:END
                  hideEmptyPlaceholder={isDraftHeroState || threadDetailLoading}
                  // SCIENT-FORK:START — the restore waits for history, and may page in older turns.
                  positionHistoryLoading={threadDetailLoading}
                  // SCIENT-FORK:END
                  emptyPlaceholderInset={composerReservedHeight}
                  topFadeEnabled={!hasTimelineTopBanner}
                  // SCIENT-FORK:START — older pages for the restore.
                  loadEarlier={loadEarlierTurns}
                  // SCIENT-FORK:END
                  {...(threadHistoryControls === undefined
                    ? {}
                    : { historyControls: threadHistoryControls })}
                />
              </ThreadWorkspaceMutationIdProvider>

              {/* SCIENT-FORK: include covered reply actions and queued messages. */}
              {showEndControl && !isThreadFindActive && (
                <div
                  className="chat-scroll-to-bottom pointer-events-none absolute z-30 flex select-none justify-center py-1.5"
                  style={{ bottom: scrollToEndClearance + 4 }}
                >
                  <Button
                    data-scroll-to-end="true"
                    // SCIENT-FORK:START — the label says how many answers are unread below.
                    aria-label={
                      unreadBelowCount > 0
                        ? gt`${plural({ count: unreadBelowCount }, { one: gtPart`Scroll to end, ${{ count: unreadBelowCount }} unread message below`, other: gtPart`Scroll to end, ${{ count: unreadBelowCount }} unread messages below` })}`
                        : gt`Scroll to end`
                    }
                    // SCIENT-FORK:END
                    onPointerDown={(event) => event.preventDefault()}
                    onClick={() => scrollToEnd(true)}
                    className="pointer-events-auto"
                    size="xs"
                    variant="glass"
                  >
                    <ChevronDownIcon className="size-3.5" />
                    <T>Scroll to end</T>
                    {scrollToEndSummary === null ? null : (
                      <span className="text-muted-foreground">
                        <span aria-hidden>· </span>
                        {scrollToEndSummary}
                      </span>
                    )}
                    {/* SCIENT-FORK:START — the unread count badge, on the button's corner. */}
                    {unreadBelowCount > 0 && (
                      <span
                        aria-hidden="true"
                        className="pointer-events-none absolute -top-1 -end-1 flex h-4 min-w-4 items-center justify-center rounded-full border border-info/20 bg-background/90 bg-linear-to-b from-info/5 to-info/5 px-1 text-3xs leading-none font-semibold text-info-foreground tabular-nums backdrop-blur-sm"
                      >
                        {unreadBelowCount > 99 ? "99+" : unreadBelowCount}
                      </span>
                    )}
                    {/* SCIENT-FORK:END */}
                  </Button>
                </div>
              )}
            </div>

            <div
              {...workspaceAreaProps(
                "composer",
                2,
                showProviderSubagentBar ? "Subagent" : undefined,
              )}
              ref={setComposerOverlayElement}
              inert={isRevertingCheckpoint}
              data-chat-composer-overlay="true"
              className={cn(
                TIMELINE_SELECTION_DRAG_LOCK_CLASS,
                "scrollbar-gutter-both",
                hasStartCards
                  ? "absolute inset-0 z-20 flex flex-col overflow-y-auto overscroll-contain py-5 *:my-auto *:shrink-0"
                  : isDraftHeroState
                    ? "pointer-events-none absolute inset-0 z-20 flex flex-col before:basis-[max(0px,calc(50%-5rem))] *:shrink-0 [@media(max-height:34rem)]:before:basis-[max(0px,calc(100%-12rem))]"
                    : "pointer-events-none absolute inset-x-0 bottom-0 z-20 pt-1.5 sm:pt-2",
              )}
            >
              <div ref={draftHeroTransitionGroupRef} className="chat-composer-lane w-full">
                <div
                  data-chat-composer-stack="true"
                  className="group/composer-stack pointer-events-auto relative z-10 mx-auto w-full max-w-(--chat-content-max-width)"
                >
                  {isDraftHeroState ? (
                    <div className={hasStartCards ? undefined : "absolute inset-x-0 bottom-full"}>
                      <div
                        className="pb-4 group-has-data-[composer-shoulder-tab]/composer-stack:pb-0"
                        style={
                          forceExpandedMobileComposer
                            ? { viewTransitionName: MOBILE_DRAFT_HEADLINE_VIEW_TRANSITION_NAME }
                            : undefined
                        }
                      >
                        <DraftHeroHeadline
                          home={showHomeCards}
                          draftId={draftId}
                          activeProjectRef={activeProjectRef}
                          activeProjectTitle={activeProject?.title ?? null}
                        />
                      </div>
                    </div>
                  ) : null}
                  <div
                    ref={draftHeroComposerAnchorRef}
                    className={cn(
                      "relative z-10",
                      // Only while the transition runs: the name stops the glass inside from blurring.
                      forceExpandedMobileComposer &&
                        "in-data-[mobile-composer-route-transition=true]:[view-transition-name:t3-mobile-composer]",
                    )}
                  >
                    {/* SCIENT-FORK:START — Scient Accounts: approvals belong to the active thread. */}
                    {activeThread ? (
                      <div className="mx-auto w-full max-w-3xl">
                        <ThreadAccountApprovals
                          environmentId={activeThread.environmentId}
                          threadId={activeThread.id}
                        />
                      </div>
                    ) : null}
                    {/* SCIENT-FORK:END */}
                    {/* SCIENT-FORK:START — keep child approvals in the composer's column. */}
                    <div className="mx-auto w-full max-w-(--chat-content-max-width)">
                      <ChildThreadApprovals
                        threadRef={activeThreadRef}
                        onOpenThread={onOpenRelatedThreadStable}
                      />
                    </div>
                    {/* SCIENT-FORK:END */}
                    <div className="relative">
                      <ComposerSurface.Shell contextRow={showComposerContextStrip}>
                        <ComposerSurface.Host
                          inert={queuedRunEdit.isSaving}
                          aria-busy={queuedRunEdit.isSaving}
                        >
                          <div className="relative z-10">
                            {showProviderSubagentBar ? (
                              <ProviderSubagentBar
                                provider={selectedProviderEntry ?? null}
                                showInstanceBadge={
                                  selectedProviderEntry !== undefined &&
                                  shouldShowInstanceBadge(
                                    selectedProviderEntry,
                                    providerInstanceEntries,
                                  )
                                }
                                modelLabel={providerSubagentModelLabel}
                                effortLabel={providerSubagentEffortLabel}
                                environmentId={environmentId}
                                status={providerSubagentStatus}
                                onOpenParent={
                                  originLink?.open === undefined ? null : openOriginStable
                                }
                                actions={
                                  selectedProviderEntry?.driverKind === "antigravity" ? (
                                    <NativeChildWorkDialog
                                      environmentId={environmentId}
                                      threadId={threadId}
                                    />
                                  ) : null
                                }
                              />
                            ) : null}
                            {/* SCIENT-FORK:START — unfinished tasks stay in view above the composer. */}
                            {composerMounted ? (
                              <ThreadTasksBar
                                key={`tasks:${routeThreadKey}`}
                                projection={serverProjection}
                              />
                            ) : null}
                            {/* SCIENT-FORK:END */}
                            {!composerMounted ? null : (
                              <ChatComposer
                                key={composerTargetKey(baseComposerDraftTarget)}
                                embedded={embedded}
                                onPromptEdit={prepareWorktreeOnEdit}
                                canOperateThread={canOperateThread}
                                reportedModelSelection={reportedModelSelection}
                                multipleModelSelections={multipleModelSelections}
                                supportsMultipleModels={
                                  serverConfig?.environment.capabilities
                                    .requiredWorktreeBootstrap === true
                                }
                                onMultipleModelSelectionsChange={setMultipleModelSelectionsStable}
                                composerRef={composerRef}
                                composerDraftTarget={composerDraftTarget}
                                environmentId={environmentId}
                                attachmentUploadsCapabilityKnown={attachmentUploadsCapabilityKnown}
                                supportsAttachmentUploads={supportsAttachmentUploads}
                                supportsQuestionAttachments={supportsQuestionAttachments}
                                maxFileAttachmentBytes={maxFileAttachmentBytes}
                                indirectUploadRoute={indirectRoute}
                                routeKind={routeKind}
                                routeThreadRef={routeThreadRef}
                                draftId={draftId}
                                activeThreadId={activeThreadId}
                                activeThread={activeThread}
                                activeThreadShell={activeThreadShell}
                                activeThreadRuns={serverProjection?.runs ?? EMPTY_RUNS}
                                readPromptHistory={readPromptHistoryStable}
                                // SCIENT-FORK:START — conversation fork availability and turned-off skills.
                                hasConversationMessages={hasConversationMessages}
                                startPage={
                                  activeProjectIsScratch && isDraftHeroState
                                    ? "projectless"
                                    : showHomeCards
                                      ? "home"
                                      : undefined
                                }
                                disabledSkills={disabledSkills}
                                // SCIENT-FORK:END
                                forceExpandedOnMobile={
                                  forceExpandedMobileComposer && isDraftHeroState
                                }
                                projectSelectionRequired={
                                  isLocalDraftThread &&
                                  activeThread?.projectId !== null &&
                                  activeProject === null
                                }
                                phase={phase}
                                canSteer={canSteer}
                                canInterrupt={canInterruptRunningThread}
                                // SCIENT-FORK:START — explicit Stop acknowledgement.
                                isStopping={isStopping}
                                // SCIENT-FORK:END
                                isSendBusy={
                                  (isSendBusy && !sendQueuesBehindSetup) ||
                                  (setupQueueSendThreadKey !== null &&
                                    setupQueueSendThreadKey === activeThreadKey) ||
                                  queuedRunEdit.isSaving ||
                                  isResuming
                                }
                                canResume={canResume && missingWorkspace === null}
                                isRevertingCheckpoint={isRevertingCheckpoint}
                                sendDisabledReason={
                                  !canOperateThread
                                    ? gt`This connection cannot change threads.`
                                    : ((missingWorkspace && !queuedRunEdit.isEditing
                                        ? gt`Workspace folder missing`
                                        : null) ??
                                      threadHandoffSendBlockReason(activeThreadShell, messages) ??
                                      (isEnvironmentChanging
                                        ? gt`Preparing machine`
                                        : isRevertingCheckpoint
                                          ? gt`Rewinding conversation`
                                          : feedbackUploading
                                            ? gt`Sending feedback`
                                            : threadLoadError !== null
                                              ? gt`Could not load conversation`
                                              : threadDetailLoading
                                                ? gt`Messages loading`
                                                : worktreeSetupBlocksSend
                                                  ? gt`Preparing worktree`
                                                  : projectCloneSendBlockReason))
                                }
                                isPreparingWorktree={isPreparingWorktree && !sendQueuesBehindSetup}
                                bannerItems={
                                  isDraftHeroState || composerBannerItems.length === 0
                                    ? EMPTY_COMPOSER_BANNER_ITEMS
                                    : composerBannerItems
                                }
                                resumeCompactionTokens={resumeCompactionTokens}
                                keepFullHistory={keepFullHistory}
                                onToggleKeepFullHistory={toggleKeepFullHistoryStable}
                                sideChatAvailable={sideChat.available}
                                sideChatDisabledReason={sideChatDisabledReason}
                                onForkLatest={onForkLatest}
                                onFreshSession={
                                  freshSessionCommandAvailable ? armFreshSessionStable : undefined
                                }
                                onUsageLimitsCommand={
                                  usageLimitsOffered && usageLimitsKey !== null
                                    ? openUsageLimits
                                    : undefined
                                }
                                environmentUnavailable={activeEnvironmentUnavailableState}
                                activePendingApproval={activePendingApproval}
                                pendingApprovals={pendingApprovals}
                                onHeldRequestIdsChange={onHeldRequestIdsChange}
                                pendingUserInputs={pendingUserInputs}
                                activePendingIsResponding={activePendingIsResponding}
                                respondingRequestIds={respondingRequestIds}
                                runtimeMode={runtimeMode}
                                defaultRuntimeMode={defaultRuntimeMode}
                                lockedProvider={modelPickerLockedProvider}
                                providerStatuses={providerStatuses as ServerProvider[]}
                                providerCatalogKnown={serverConfig !== null}
                                activeProjectDefaultModelSelection={
                                  activeProjectDefaultModelSelection
                                }
                                activeThreadModelSelection={composerThreadModelSelection}
                                activeProjectId={activeProject?.id ?? null}
                                projectName={activeProjectName ?? undefined}
                                compactThreadUnavailable={compactThreadUnavailable}
                                compactDisabled={compactDisabled}
                                resolvedTheme={resolvedTheme}
                                settings={settings}
                                keybindings={keybindings}
                                getShortcutContext={getShortcutContextStable}
                                terminalOpen={Boolean(terminalUiState.terminalOpen)}
                                gitCwd={gitCwd}
                                pullRequestProjectId={
                                  supportsPullRequests ? (activeProject?.id ?? null) : null
                                }
                                pullRequestRepository={
                                  supportsPullRequests ? activeProjectRepository : null
                                }
                                threadPullRequests={
                                  (activeThreadShell ?? activeThread)?.pullRequests
                                }
                                onComposerOverlayHeightChange={publishComposerOverlayHeightStable}
                                permissionsShownInStrip={
                                  showComposerContextStrip && !isServerThread
                                }
                                promptRef={promptRef}
                                composerImagesRef={composerImagesRef}
                                composerFilesRef={composerFilesRef}
                                composerTerminalContextsRef={composerTerminalContextsRef}
                                onPageScrollKeyDown={onComposerPageScrollKeyDownStable}
                                onPageScrollKeyUp={onComposerPageScrollKeyUpStable}
                                onPageScrollRelease={onComposerPageScrollReleaseStable}
                                onCompactContext={onComposerCompactContextStable}
                                onSend={onComposerSendStable}
                                onSteerNextQueuedMessage={steerNextQueuedMessageStable}
                                threadOwesWork={threadOwesWorkStable}
                                onResume={onComposerResumeStable}
                                onInterrupt={onInterruptStable}
                                // SCIENT-FORK:START — conversation fork from the composer.
                                onForkConversation={onForkConversation}
                                // Goal and Plan chips beside the attach button.
                                modeChips={{
                                  goal: activeThreadShell?.goal ?? null,
                                  planMode: activeProviderThread?.planMode === true,
                                  loop: activeProviderThread?.loop ?? null,
                                  timestampFormat,
                                  driver: lockedProvider,
                                  onSendCommand: activeThread ? sendModeChipCommand : undefined,
                                }}
                                // SCIENT-FORK:END
                                onSelectActivePendingUserInputOption={
                                  onSelectActivePendingUserInputOptionStable
                                }
                                onAdvanceActivePendingUserInput={
                                  onAdvanceActivePendingUserInputStable
                                }
                                onDismissActivePendingUserInput={onDismissUserInputStable}
                                onPreviousActivePendingUserInputQuestion={
                                  onPreviousActivePendingUserInputQuestionStable
                                }
                                onChangeActivePendingUserInputCustomAnswer={
                                  onChangeActivePendingUserInputCustomAnswer
                                }
                                onProviderModelSelect={onProviderModelSelectStable}
                                onOpenProviderSetup={openProviderSetupStable}
                                getModelDisabledReason={getModelDisabledReason}
                                handleRuntimeModeChange={handleRuntimeModeChangeStable}
                                focusComposer={focusComposerStable}
                                scheduleComposerFocus={scheduleComposerFocusStable}
                                setThreadError={setThreadError}
                                onExpandImage={onExpandDraftImage}
                                onFileOpen={openFileAttachmentStable}
                                editingQueuedAttachments={queuedRunEdit.editingAttachments}
                                removedEditingQueuedAttachments={
                                  queuedRunEdit.removedEditingAttachments
                                }
                                onRemoveEditingQueuedAttachment={
                                  queuedRunEdit.removeEditingAttachment
                                }
                                onRestoreEditingQueuedAttachment={
                                  queuedRunEdit.restoreEditingAttachment
                                }
                                canMoveEditingQueuedMessageToStash={
                                  queuedRunEdit.canMoveEditToStash
                                }
                                onMoveEditingQueuedMessageToStash={queuedRunEdit.removeEditedRun}
                              />
                            )}
                          </div>
                        </ComposerSurface.Host>
                        <div className="min-h-0">
                          <div
                            data-terminal-open={terminalUiState.terminalOpen ? "true" : undefined}
                            className="relative z-0"
                          >
                            {showComposerContextStrip && (
                              <div className="pointer-events-auto">
                                <BranchToolbar
                                  forceNewWorktree={multipleModelSelections !== null}
                                  ref={branchToolbarRef}
                                  environmentId={activeThread.environmentId}
                                  threadId={activeThread.id}
                                  projectId={activeThread.projectId}
                                  worktreePath={activeThread.worktreePath}
                                  isServerThread={isServerThread}
                                  showGitControls={workspaceModesOffered}
                                  showBranchControls={isGitRepo}
                                  {...(routeKind === "draft" && draftId ? { draftId } : {})}
                                  onEnvModeChange={onEnvModeChangeStable}
                                  startFromOrigin={startFromOrigin}
                                  onStartFromOriginChange={onStartFromOriginChange}
                                  envMode={envMode}
                                  {...(canOverrideServerThreadEnvMode
                                    ? {
                                        activeThreadBranchOverride: activeThreadBranch,
                                        onActiveThreadBranchOverrideChange:
                                          setPendingServerThreadBranch,
                                      }
                                    : {})}
                                  envLocked={workspaceLocked}
                                  machineLocked={machineLocked}
                                  onComposerFocusRequest={scheduleComposerFocusStable}
                                  {...(canCheckoutPullRequestIntoThread
                                    ? { onCheckoutPullRequestRequest: openPullRequestDialogStable }
                                    : {})}
                                  {...(canChangeEnvironment
                                    ? { onEnvironmentChange: onEnvironmentChangeStable }
                                    : {})}
                                  autoEnvironmentLabel={autoEnvironmentLabel}
                                  onAutoEnvironment={
                                    draftId &&
                                    !machineLocked &&
                                    canAutoBalanceEnvironments &&
                                    loadBalancingSettings.loadBalancingEnabled
                                      ? onAutoEnvironmentStable
                                      : undefined
                                  }
                                  availableEnvironments={logicalProjectEnvironments}
                                  {...(isServerThread
                                    ? {}
                                    : {
                                        trailing: (
                                          // SCIENT-FORK:START — the strip button opens its own Permissions card.
                                          <ComposerContextPermissions
                                            environmentId={environmentId}
                                            runtimeMode={runtimeMode}
                                            supportedRuntimeModes={draftSupportedRuntimeModes(
                                              activeProviderStatus?.supportedRuntimeModes,
                                              multipleModelSelections,
                                              providerStatuses,
                                            )}
                                            instanceId={draftRuntimeModeLimitsInstance(
                                              activeProviderStatus?.instanceId,
                                              multipleModelSelections,
                                            )}
                                            cwd={gitCwd}
                                            onRuntimeModeChange={handleRuntimeModeChangeStable}
                                          />
                                          // SCIENT-FORK:END
                                        ),
                                      })}
                                />
                              </div>
                            )}
                          </div>
                        </div>
                      </ComposerSurface.Shell>
                      {isDraftHeroState && composerBannerItems.length > 0 ? (
                        // Out of flow, like the headline, so a notice never moves the centered composer.
                        // Short windows keep the notice in flow so it can use the space above.
                        <div
                          className={
                            hasStartCards
                              ? "flex flex-col gap-1 pt-4"
                              : "absolute inset-x-0 top-full flex flex-col gap-1 pt-4 [@media(max-height:34rem)]:static"
                          }
                        >
                          <ComposerBannerStack items={composerBannerItems} detached />
                        </div>
                      ) : null}
                    </div>
                    <ComposerSurface.BottomInset />
                  </div>
                  {showHomeCards ? <ProjectStartCards draftId={draftId} mode="home" /> : null}
                </div>
              </div>
            </div>

            {/* SCIENT-FORK:START — keeps open compute figures current. */}
            {embedded ? null : (
              <ScientComputeFigureFollower
                activeThreadRef={activeThreadRef}
                activeWorkspaceRoot={activeWorkspaceRoot}
                openStaticArtifacts={openStaticArtifacts}
              />
            )}
            {/* SCIENT-FORK:END */}

            {canOperatePreview && activeThreadRef && activeEnvironmentServerBrowser ? (
              <PreviewSessionSync threadRef={activeThreadRef} />
            ) : null}
            {activeThreadRef && shownPreviewMiniPlayer && !embedded ? (
              <ThreadPreviewMiniPlayerHost
                key={`${activeThreadKey}:${shownPreviewMiniPlayer.content.id}`}
                threadRef={activeThreadRef}
                miniPlayer={shownPreviewMiniPlayer}
              />
            ) : null}

            {embedded ? null : (
              <>
                <BranchRestoreConfirmHost
                  threadKey={activeThreadKey}
                  threadBranch={localCheckoutBranchMismatch?.threadBranch ?? ""}
                  canWriteSourceControl={canWriteSourceControl}
                  onConfirm={handleSwitchCheckoutToThreadStable}
                />

                <ThreadDetailsPanelHost
                  anchor={threadPanelPopoverAnchorRef}
                  handle={threadPanelPopoverHandle}
                  forceNewWorktree={multipleModelSelections !== null}
                  environmentId={detailsEnvironmentId}
                  threadId={detailsThreadId}
                  projectId={detailsProjectId}
                  worktreePath={detailsWorktreePath}
                  isServerThread={isServerThread}
                  {...(draftId ? { draftId } : {})}
                  composerDraftTarget={composerDraftTarget}
                  activeProjectName={activeProject?.title}
                  activeProjectScripts={activeProject ? activeProjectScripts : undefined}
                  preferredScriptId={
                    activeProject ? (lastInvokedScriptByProjectId[activeProject.id] ?? null) : null
                  }
                  keybindings={keybindings}
                  availableEditors={availableEditors}
                  showOpenInPicker={showOpenInPicker}
                  openInShortcutEnabled={
                    !(
                      rightPanelOpen &&
                      renderedRightPanelSurface?.kind === "file" &&
                      renderedRightPanelSurface.attachment === undefined
                    )
                  }
                  gitCwd={gitCwd}
                  workspace={threadWorkspace}
                  isGitRepo={isGitRepo}
                  offersWorkspaceModes={workspaceModesOffered}
                  envLocked={workspaceLocked}
                  machineLocked={machineLocked}
                  availableEnvironments={logicalProjectEnvironments}
                  autoEnvironmentLabel={autoEnvironmentLabel}
                  onAutoEnvironment={
                    draftId &&
                    !machineLocked &&
                    canAutoBalanceEnvironments &&
                    loadBalancingSettings.loadBalancingEnabled
                      ? onAutoEnvironmentStable
                      : undefined
                  }
                  {...(canChangeEnvironment
                    ? { onEnvironmentChange: onEnvironmentChangeStable }
                    : {})}
                  onEnvModeChange={onEnvModeChangeStable}
                  envMode={envMode}
                  {...(canOverrideServerThreadEnvMode
                    ? {
                        activeThreadBranchOverride: activeThreadBranch,
                        onActiveThreadBranchOverrideChange: setPendingServerThreadBranch,
                      }
                    : {})}
                  startFromOrigin={startFromOrigin}
                  onStartFromOriginChange={onStartFromOriginChange}
                  {...(canCheckoutPullRequestIntoThread
                    ? { onCheckoutPullRequestRequest: openPullRequestDialogStable }
                    : {})}
                  onComposerFocusRequest={scheduleComposerFocusStable}
                  {...(isGitRepo ? { onOpenChanges: openChangesFromThreadPanelStable } : {})}
                  onRunProjectScript={runProjectScriptStable}
                  onAddProjectScript={saveProjectScriptStable}
                  onUpdateProjectScript={updateProjectScriptStable}
                  onDeleteProjectScript={deleteProjectScriptStable}
                  usage={{
                    providerInstanceId: activeProviderInstanceId,
                    model: activeUsageModel,
                    sources: serverConfig?.usageLimitSources ?? EMPTY_USAGE_LIMIT_SOURCES,
                    contextWindow: contextWindowIsSelectedProviders ? activeContextWindow : null,
                  }}
                  taskList={detailsTaskList}
                />

                <PullRequestThreadDialogHost
                  threadKey={activeThreadKey}
                  environmentId={detailsEnvironmentId}
                  threadId={detailsThreadId}
                  cwd={activeProject?.workspaceRoot ?? null}
                  onPrepared={handlePreparedPullRequestThreadStable}
                />
              </>
            )}
          </ThreadFindCanvas>
        </div>

        {embedded ? null : (
          <ChatTerminalDrawers
            activeThreadKey={activeThreadKey}
            activeTerminalOpen={Boolean(terminalUiState.terminalOpen)}
            composerHeight={composerReservedHeight}
            launchContext={activeTerminalLaunchContext ?? null}
            onTerminalOpenChange={setTerminalOpenStable}
            toggleShortcutLabel={toggleTerminalShortcutLabel ?? undefined}
            splitShortcutLabel={splitTerminalShortcutLabel ?? undefined}
            splitVerticalShortcutLabel={splitTerminalVerticalShortcutLabel ?? undefined}
            newShortcutLabel={newTerminalShortcutLabel ?? undefined}
            closeShortcutLabel={closeTerminalShortcutLabel ?? undefined}
            keybindings={keybindings}
            onAddTerminalContext={addTerminalContextToDraftStable}
          />
        )}
        {activeThreadRef && !embedded ? (
          <RightPanelTerminalReconciler threadRef={activeThreadRef} />
        ) : null}
      </div>

      {rightPanelPresent && activeThreadRef && !embedded ? (
        <OpenPodcastContext
          value={activeProject && activeWorkspaceRoot ? openPodcastForThread : null}
        >
          <ChatRightPanel
            ref={rightPanelTabsRef}
            threadRef={activeThreadRef}
            sheet={shouldUsePlanSidebarSheet}
            workspaceLayoutElement={workspaceLayoutElement}
            // `undefined` selects the hook's single app-wide key.
            widthStorageKey={
              settings.sharedPanelWidth
                ? undefined
                : `t3code:preview-panel-width:${activeThreadKey}`
            }
            sheetAnimationDurationMs={panelAnimationsActive ? panelAnimationDurationMs : 0}
            onCloseSheet={closePreviewPanelStable}
            open={rightPanelOpen}
            keybindings={keybindings}
            getShortcutContext={getShortcutContextStable}
            maximized={rightPanelMaximized}
            layoutControls={
              rightPanelOpen ? (
                <div className="me-px flex items-center gap-1">
                  <RightPanelMaximizeControl
                    maximized={rightPanelMaximized}
                    onToggle={toggleRightPanelMaximizedStable}
                    shortcutLabel={rightPanelMaximizeShortcutLabel}
                  />
                  {panelToggleControls}
                </div>
              ) : null
            }
            surfaces={renderedRightPanelSurfaces}
            selectionScope={activeThreadKey}
            environmentId={activeThreadRef.environmentId}
            activeSurfaceId={renderedRightPanelSurface?.id ?? null}
            pendingSurfaceIds={genericPendingFileSurfaceIds}
            attentionSurfaceIds={markdownAttentionSurfaceIds}
            terminalLabelsById={activeTerminalLabelsById}
            onActivate={activateRightPanelSurfaceStable}
            onKeepFile={keepFileSurfaceStable}
            onCloseSurface={closeRightPanelSurfaceStable}
            onCloseSelectedSurfaces={closeSelectedRightPanelSurfaces}
            onOpenInMainView={openSurfaceInMainView}
            onRenameDevice={(surfaceId, title) => {
              if (activeThreadRef)
                useRightPanelStore
                  .getState()
                  .renameDevice(
                    activeThreadRef,
                    surfaceId,
                    title,
                    messages(msg({ context: "a simulator or emulator" })`Device`),
                  );
            }}
            onCloseOtherSurfaces={closeOtherRightPanelSurfacesStable}
            onCloseSurfacesToRight={closeRightPanelSurfacesToRightStable}
            onCloseAllSurfaces={closeAllRightPanelSurfacesStable}
            onMoveSurfaces={moveRightPanelSurfacesStable}
            onCopyFilePath={copyRightPanelFilePathStable}
            onAddBrowser={() => createBrowserSurface()}
            onAddBrowserInProfile={createBrowserSurfaceStable}
            onAddTerminal={addTerminalSurfaceStable}
            onAddDiff={addDiffSurfaceStable}
            onAddFiles={addFilesSurfaceStable}
            onAddPullRequest={addPullRequestSurfaceStable}
            onAddPullRequests={addPullRequestsSurfaceStable}
            onAddSources={addSourcesSurface}
            onAddRecordings={
              activeProject &&
              activeThreadRef &&
              activeProject.environmentId === primaryEnvironment?.environmentId
                ? () =>
                    useRightPanelStore
                      .getState()
                      .openScient(activeThreadRef, scientRecordingsSurface(activeProject.id))
                : undefined
            }
            onAddPodcast={
              activeProject && activeWorkspaceRoot
                ? () => openPodcastCollection(activeThreadRef, "project")
                : undefined
            }
            // SCIENT-FORK:START — "+" and its shortcut open the launcher as a tab
            onAddNewTab={addNewTabSurface}
            onDuplicateSurface={panelTabs.duplicateSurface}
            onOpenSurfaceInNewWindow={panelTabs.openSurfaceInNewWindow}
            // SCIENT-FORK:END
            onAddDocuments={addDocumentsSurface}
            documentsAvailable={activeWorkspaceRoot !== undefined}
            onAddCompute={addComputeSurface}
            onAddDevice={addDeviceSurfaceStable}
            onAddSubagents={isServerThread ? addSubagentsSurfaceStable : undefined}
            onAddSideChat={sideChatsOffered ? openSideChatStable : undefined}
            browserAvailable={canOperatePreview && browserAvailable}
            terminalAvailable={activeProject !== null && canOperateTerminal}
            diffAvailable={diffAvailable}
            filesAvailable={activeWorkspaceRoot !== undefined}
            pullRequestAvailable={pullRequestSurfaceAvailable}
            pullRequestsAvailable={linkedItemsSurfaceAvailable}
            sourcesAvailable={activeProject !== null && activeWorkspaceRoot !== undefined}
            computeAvailable={activeProject !== null && activeWorkspaceRoot !== undefined}
            deviceAvailable={activeThreadRef !== null}
            subagentsAvailable={subagentsSurfaceAvailable}
            subagentsStatus={subagentsTabStatus}
            sideChatAvailable={sideChat.available}
            sideChatDisabledReason={sideChatDisabledReason}
          >
            {/* SCIENT-FORK:START — the project's file list can sit beside any tab, whose page can open it in a new window */}
            {rightPanelContentShown ? (
              <ThreadPanelFilesLayout
                surface={renderedRightPanelSurface}
                environmentId={activeThreadRef.environmentId}
                cwd={activeWorkspaceRoot}
                projectName={activeProjectName}
                workspace={threadWorkspace}
                filesHead={filesHead}
                onOpenFile={openFileSurfaceStable}
                onOpenFileSource={openFileSourceSurface}
              >
                <PanelTabNewWindowProvider
                  surface={renderedRightPanelSurface}
                  onOpen={panelTabs.openSurfaceInNewWindow}
                >
                  {rightPanelContent}
                </PanelTabNewWindowProvider>
              </ThreadPanelFilesLayout>
            ) : null}
            {/* SCIENT-FORK:END */}
          </ChatRightPanel>
        </OpenPodcastContext>
      ) : null}

      <RevertConfirmHost
        threadKey={routeThreadKey}
        environmentId={environmentId}
        taskFolderPath={activeThreadWorktreePath}
        projection={checkpoints && checkpointScopes ? { checkpoints, checkpointScopes } : null}
        worktreePath={activeThread?.worktreePath ?? null}
        onConfirm={onConfirmRevertStable}
        // SCIENT-FORK:START — the dialog stays open while rewinding, says why files stay, and
        // shows file-history diagnostics and the last failure.
        reverting={isRevertingCheckpoint}
        describeUnrestorableFiles={(reason) => describeUnrestorableRevertFiles(reason, messages)}
        renderDetails={(error) => (
          <ScientRevertDialogDiagnostics fileHistoryIssue={fileHistoryIssue} error={error} />
        )}
        // SCIENT-FORK:END
      />
      {embedded ? null : <LinkPullRequestDialogHost />}
      {/* A side chat's files open over its parent. A workflow step's thread has no parent chat. */}
      {!activeThreadRef ||
      (parentPanel && scopedThreadKey(parentPanel.hostRef) !== activeThreadKey) ? null : (
        <ThreadFilePreviewDialogHost
          threadRef={activeThreadRef}
          workspaceRoot={activeWorkspaceRoot}
          projectName={activeProject?.title ?? null}
          projectId={activeProject?.id}
          composerDraftTarget={composerDraftTarget}
          keybindings={keybindings}
          availableEditors={availableEditors}
          pendingSurfaceIds={pendingFileSurfaceIds}
          onPendingChange={handleFilePendingChangeStable}
          workspace={threadWorkspace}
          filesHead={filesHead}
          onOpenFileSource={openFileSourceSurface} // SCIENT-FORK
        />
      )}
      {embedded || backgroundThread || poppedOut ? null : (
        <ThreadHandoffFollower shell={activeThreadShell} />
      )}
      {/* SCIENT-FORK:START — useAcknowledgeAnswer is the automatic visit writer; upstream's
          ThreadVisitWatermark would mark a background window or an unloaded answer read.
          Opens still rank threads in search, recorded without moving the watermark. */}
      <ThreadOpenRecorder threadRef={routeThreadRef} />
      <ThreadHtmlPreviewTheme threadRef={routeThreadRef} />
      {/* SCIENT-FORK:END */}
      <ExpandedImageDialogHost
        threadKey={routeThreadKey}
        onAttachFile={canAttachPreviewFile ? onAttachPreviewFile : undefined}
      />
      {/* SCIENT-FORK:START — the fork dialog. */}
      <ScientChatForkDialog
        fork={forkCommand}
        activeThread={activeThread}
        activeThreadId={activeThreadId}
        activeThreadEnvironmentId={activeThreadEnvironmentId}
        activeThreadRef={activeThreadRef}
        activeWorkspaceRoot={activeWorkspaceRoot}
        forkWorktreeAvailability={forkWorktreeAvailability}
      />
      {/* SCIENT-FORK:END */}
    </div>
  );
  return (
    <FileMetadataThreadProvider
      threadRef={activeThreadRef}
      cwd={activeWorkspaceRoot}
      checkpoints={serverProjection?.checkpoints}
      checkpointScopes={serverProjection?.checkpointScopes}
    >
      {/* SCIENT-FORK:START — an embedded side chat offers none, so it clears the parent's. */}
      <SideChatCitationContext value={sideChatCitation}>{content}</SideChatCitationContext>
      {/* SCIENT-FORK:END */}
    </FileMetadataThreadProvider>
  );
}

// Keep a standalone handoff footer stable when provider checks only change timestamps.
function usePendingHandoffRow(
  environmentId: EnvironmentId,
  providerEnvironmentId: EnvironmentId | undefined,
  cwd: string | null,
  projection: ReturnType<typeof selectPendingHandoffSource>,
  selection: ModelSelection | null | undefined,
  freshSession: boolean,
) {
  const providers = useAtomValue(
    providersIgnoringCheckedAtAtom(providerEnvironmentId ?? environmentId),
  );
  const available = providerEnvironmentId === undefined ? EMPTY_PROVIDERS : providers;
  const endpoints = resolvePendingHandoff(projection, selection, available, freshSession);
  if (endpoints === null) return null;
  return (
    <div className="chat-content-lane">
      <HandoffRow
        environmentId={environmentId}
        endpoints={endpoints}
        providers={resolveProvidersForCwd(available, cwd)}
        pending
      />
    </div>
  );
}

// Chromium on Linux pastes PRIMARY into the focused editable unless the middle mouseup is cancelled.
function preventMiddleClickPasteOutsideEditable(event: ReactMouseEvent) {
  if (event.button !== 1 || isEditableFocused(event.target)) return;
  event.preventDefault();
}

function PreviewSessionSync(props: { readonly threadRef: ScopedThreadRef }) {
  usePreviewSession(props.threadRef);
  return null;
}

// SCIENT-FORK: chat follows the user's content direction.
export default function ChatView(props: ChatViewProps) {
  const contentDirection = useClientSettings((settings) => settings.contentDirection);

  return (
    <ContentDirectionScope direction={contentDirection}>
      <ChatViewContent {...props} />
    </ContentDirectionScope>
  );
}
