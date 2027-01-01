// SCIENT-FORK: bounded local send outcomes.
import type { Receipt } from "../../scient/voice/dictationMeasure";
import { sent } from "../../scient/analytics/responsiveness";
import { useAtomCommand } from "../../state/use-atom-command";
import { skillReloadRefresh } from "@t3tools/client-runtime/providerSkills";
import * as Equal from "effect/Equal";
import { type M, useMessages, msg } from "gt-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";

import {
  isClearComposerCommand,
  isForkComposerCommand,
  parseSideChatCommand,
} from "@t3tools/shared/composerTrigger";
import { readWorktreeBaseBranch } from "../../worktreeRepositoryChoiceStore";
import { armFreshSession, disarmFreshSession, readFreshSessionArm } from "./freshSessionArms";
import { MessageId } from "@t3tools/contracts/baseSchemas";
import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";
import type { ChatComposerHandle } from "./ChatComposer";
import { chatActionErrorMessage, getAntigravitySendBlockReason } from "../ChatView.logic";
import { shouldCompactBeforeSend } from "./compaction.logic";
import { declineShownApprovalsBeforeSend } from "./approvalSendGuard";
import { readFileAsDataUrl } from "../../lib/imageCompression";
import { stripInlineContextReferences } from "@t3tools/client-runtime/composer-editor/inline-context-references";
import { collectSelectedScientSkillNames } from "~/scient/skills/selectedSkillNames";
import {
  queueSubmissionId,
  payloadFingerprint,
  uploadSubmissionKey,
  rememberUploadedSubmission,
  acknowledgeQueueSubmission,
  isRejectedSubmission,
  isDispatchCommandError,
  retireRejectedQueueSubmission,
  composerSubmissionMatchesDraft,
} from "../../scient/threadQueue/submission";
import { CommandId } from "@t3tools/contracts/baseSchemas";
import { composerCitationsToPlainText } from "@t3tools/shared/composerCitations";
import { buildTemporaryWorktreeBranchName } from "@t3tools/shared/git";
import { randomHex, randomUUID } from "~/lib/utils";
import {
  settleQueueAdmissionPreview,
  shouldPreviewQueueAdmission,
} from "~/scient/threadQueue/optimisticQueuePresentation";
import { getComposerPromptInjectionState, getComposerProviderState } from "./composerProviderState";
import { flushComposerDraftPersistence } from "../../composerDraftStore";
// SCIENT-FORK: thread rooms.
import { roomPostAppliesNow, useRoomComposerPost } from "../../scient/room/roomComposer";
import {
  composerSendIsForPeople,
  isAlternateComposerSend,
} from "../../scient/room/roomComposerRouting";

import {
  mergeDirectPreviewAnnotation,
  resolveBackgroundDraftWorkspaceOptions,
  shouldDockDraftHeroForSubmission,
  buildExpiredTerminalContextToastCopy,
  deriveComposerSendState,
  boundAttachmentIds,
  formatOutgoingPrompt,
  optimisticMessageAttachments,
  planComposerTurn,
  deriveComposerSendTitle,
  snapshotComposerSend,
  makeThreadErrorSetter,
  withMessageContext,
} from "../ChatView.logic";
import { isUsageLimitsCommand } from "@t3tools/shared/usageLimits";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { DEFAULT_MODEL } from "@t3tools/contracts/model";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { PreviewAnnotationPayload } from "@t3tools/contracts/ipc";
import type {
  ResponseContextRecord,
  ThreadContextRecord,
} from "@t3tools/contracts/composerContext";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { ProviderInteractionMode, RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { wasBootstrapThreadDeleted, wasLaunchThreadIdTaken } from "@t3tools/client-runtime/errors";
import { sendApprovalFeedback } from "@t3tools/client-runtime/state/thread-requests";
import {
  parseCodexFeedbackCommand,
  submitCodexFeedback,
  type CodexFeedbackSubmission,
} from "@t3tools/client-runtime/state/threads";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
// SCIENT-FORK:START — `/feedback` sends feedback to the Scient team.
import { feedbackAvailable } from "../../scient/feedback/FeedbackDialog";
import { requestFeedback } from "../../scient/feedback/feedbackStore";
import {
  codexOpenAiFeedbackText,
  parseScientFeedbackCommand,
} from "../../scient/feedback/feedbackSlashCommand";
// SCIENT-FORK:END
import { createModelSelection } from "@t3tools/shared/model";
import { type SetStateAction, useLayoutEffect, useRef } from "react";
import { useNavigate } from "@tanstack/react-router";
import {
  isAtomCommandInterrupted,
  isAtomCommandOutcomeUnknown,
  settlePromise,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import {
  collapseExpandedComposerCursor,
  type ComposerSubmissionIntent,
} from "../../composer-logic";
import { type ChatMessage, DEFAULT_INTERACTION_MODE } from "../../types";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { newMessageId, newThreadId } from "~/lib/utils";
import { planAdvanceToNextThread } from "../../advanceToNextThread";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { readPendingWorkspaceDefault } from "../../lib/draftWorkspaceDefaults";
import { buildThreadRouteParams } from "../../threadRoutes";
import {
  beginBackgroundDraftSubmissionByRef,
  canRestoreFailedComposerDraft,
  clearBackgroundDraftSubmissionByRef,
  finalizePromotedDraftThreadByRef,
  markPromotedDraftThreadByRef,
  restoreFailedDraftThread,
  checkoutPullRequestUrlToLink,
  composerDraftHasUserContent,
  composerTargetKey,
  isFollowUpDraft,
  markFollowUpDraft,
  markUnconfirmedDraft,
  type ComposerFileAttachment,
  type ComposerImageAttachment,
  type DraftThreadEnvMode,
  useComposerDraftStore,
  DraftId,
} from "../../composerDraftStore";
import {
  collectInlineContextIds,
  ensureInlineContextReferences,
  formatInlineContextReference,
} from "@t3tools/client-runtime/composer-editor/inline-context-references";
import {
  buildMessageContext,
  previewAnnotationContextReference,
  responseContextReference,
} from "../../lib/composerContextRecords";
import { environmentServerConfigsAtom, serverEnvironment } from "../../state/server";
import { startComposerTurn, threadEnvironment } from "../../state/threads";
import { vcsEnvironment } from "../../state/vcs";
import { runMobileComposerTransition } from "./draftHeroTransition";
import { useClientSettingsHydrated } from "../../hooks/useSettings";
import { useStableCallback } from "../../hooks/useStableCallback";
import { environmentPresentations } from "../../state/presentation";
import {
  approvalRedirectNotice,
  loadBalancingSendWarning,
  multipleModelSendBlock,
  referencedThreadContexts,
} from "./composerSend.logic";
import { useMultipleModelSend } from "./useMultipleModelSend";
import type { SideChatMessage } from "./useSideChat";
import {
  FORK_UNAVAILABLE,
  type ComposerDispatchMode,
  type ForkLatest,
} from "@t3tools/client-runtime/state/composer-dispatch";
import {
  getUploadedAttachments,
  refreshExpiredAttachmentUploads,
  readAttachmentUpload,
  releaseDraftAttachments,
  retryAttachmentUpload,
  startAttachmentUpload,
} from "../../lib/attachmentUploadQueue";
// SCIENT-FORK: read the live thread if a send loses its receipt.
import {
  readStreamedAdmission,
  restoredSubmission,
  watchRestoredSubmission,
  showUnconfirmedSend,
  closeUnconfirmedSend,
} from "../../scient/threadQueue/unconfirmedSend";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import {
  countPreparingComposerImages,
  holdComposerSend,
  watchComposerSendEdits,
} from "./preparingComposerImages";
// SCIENT-FORK: work claimed while a send waits for images (a thread import) still blocks it.
import { notifyIfDraftWorkPending } from "./pendingDraftWork";
// SCIENT-FORK: a blocked send says why.
import { notifyComposerSendBlocked } from "./composerSendBlocked";
import {
  composerImageDedupKey,
  environmentFileUploadLimit,
  fileAttachmentCapabilityBlockReason,
} from "./composerAttachmentFiles";
import { useLinkedEnvironments } from "../../state/peerLinks";
import { readEnvironmentScope, readPreparedConnection } from "../../state/session";
import { ensureWorktreeLayoutApproved } from "../../worktreeLayoutApproval";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import {
  ATTACHMENT_ONLY_BOOTSTRAP_PROMPT,
  threadContextsOutsideEnvironment,
} from "@t3tools/shared/composerContextReferences";
import {
  draftFanoutSelectionsAtom,
  draftSendState,
  prepareTurnAttachments,
  restoreComposerDraft,
} from "./chatViewSend";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import type { Dispatch } from "react";
import type { ComposerThreadTarget } from "../../composerDraftStore";
import type { ProviderInstanceEntry } from "../../providerInstances";
import type { SessionPhase } from "../../types";
import type { DraftSessionState } from "../../composerDraftStore";
import { draftSendGroup } from "../../lib/draftThreadGroup";
import type { ComposerHandleRef } from "../../composerHandleContext";
import type { useLogicalProjectEnvironments } from "../../hooks/useLogicalProjectEnvironments";
import type { useDraftEnvironmentRouting } from "./useDraftEnvironmentRouting";
import type { LocalDispatchActions } from "./useLocalDispatchState";
import type { PendingThreadSendState } from "./usePendingThreadRequests";
import type { useQueuedRunEdit } from "./useQueuedRunEdit";
import type { useReadingFollow } from "./useReadingFollow";
import type { useUsageLimitsPanel } from "./useUsageLimitsPanel";
import type { useWorktreeSetup } from "./useWorktreeSetup";

const ENVIRONMENT_UNAVAILABLE_SEND_TOAST_TRAIL_SIZE = 3;

function readEnvironmentPresentation(environmentId: EnvironmentId) {
  return appAtomRegistry.get(environmentPresentations.presentationsAtom).get(environmentId);
}

function liveAttachmentCapabilities(
  environmentId: EnvironmentId,
  files: ReadonlyArray<ComposerFileAttachment>,
  m: M,
) {
  const config = appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId) ?? null;
  const supportsAttachmentUploads = config !== null;
  return {
    supportsAttachmentUploads,
    fileBlockReason: fileAttachmentCapabilityBlockReason(
      {
        files,
        environmentId,
        attachmentUploadsCapabilityKnown: config !== null,
        supportsAttachmentUploads,
        ...environmentFileUploadLimit(config, readPreparedConnection(environmentId)),
      },
      m,
    ),
  };
}

// The reply leads the message, so its card sits above the text it is about. Text that
// already points at that response, from a pasted card, keeps its one reference.
function withReplyReference(prompt: string, replyTo: ResponseContextRecord | null) {
  return replyTo && !collectInlineContextIds(prompt).includes(replyTo.contextId)
    ? `${formatInlineContextReference(responseContextReference(replyTo))} ${prompt}`
    : prompt;
}

function draftHasNonPromptContent(target: ComposerThreadTarget) {
  const draft = useComposerDraftStore.getState().getComposerDraft(target);
  return draft ? composerDraftHasUserContent({ ...draft, prompt: "" }) : false;
}

type DraftEnvironmentRouting = ReturnType<typeof useDraftEnvironmentRouting>;
type UsageLimitsPanel = ReturnType<typeof useUsageLimitsPanel>;
type TimelineFollow = ReturnType<typeof useReadingFollow>;

export interface ComposerSendInput {
  readonly serverProjection: Pick<ThreadStructure, "runs"> | null;
  readonly hasHeldQueuedRuns: boolean;
  readonly captureSendReadingPosition: TimelineFollow["captureSendReadingPosition"];
  readonly frameSubmittedMessage: TimelineFollow["frameSubmittedMessage"];

  readonly workspaceMissing?: boolean;
  readonly environmentId: EnvironmentId;
  readonly routeThreadKey: string;
  readonly currentRouteThreadKeyRef: { readonly current: string | null };
  readonly draftId: DraftId | null;
  readonly draftThread: DraftSessionState | null;
  readonly activeThread: EnvironmentThreadShell | undefined;
  readonly activeThreadKey: string | null;
  readonly activeThreadBranch: string | null;
  readonly activeProject: EnvironmentProject | null;
  readonly activeProjectIsScratch: boolean;
  readonly activeProjectDefaultModelSelection: ModelSelection | null;
  readonly activeMessageCount: number;
  readonly isServerThread: boolean;
  readonly isLocalDraftThread: boolean;
  readonly isGitRepo: boolean;
  /** Undefined until the project folder's Git status has loaded. */
  readonly knownIsGitRepo: boolean | undefined;
  readonly phase: SessionPhase;
  readonly sendEnvMode: DraftThreadEnvMode;
  /** Tracked repositories a new worktree takes; undefined leaves the choice to the server. */
  readonly worktreeRepositories: ReadonlyArray<{ readonly path: string }> | undefined;
  readonly startFromOrigin: boolean;
  readonly localCheckoutBranchMismatch: {
    readonly threadBranch: string;
    readonly currentBranch: string;
  } | null;
  readonly logicalProjectEnvironments: ReturnType<typeof useLogicalProjectEnvironments>;
  readonly providerInstanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  readonly composerRef: ComposerHandleRef;
  readonly composerDraftTarget: ComposerThreadTarget;
  readonly promptRef: { current: string };
  readonly feedbackUploadsInFlightRef: { readonly current: Set<string> };
  readonly queuedRunEdit: ReturnType<typeof useQueuedRunEdit>;
  readonly isRevertingCheckpoint: boolean;
  readonly threadDetailLoading: boolean;
  readonly activeEnvironmentUnavailable: boolean;
  readonly isSendBusy: boolean;
  readonly sendQueuesBehindSetup: boolean;
  readonly isDraftHeroState: boolean;
  readonly panelAnimationsActive: boolean;
  readonly panelAnimationDurationMs: number;
  readonly keepFullHistory: boolean;
  /** `/clear` can arm a fresh session on this thread. */
  readonly freshSessionAvailable: boolean;
  readonly onForkLatest: ForkLatest | undefined;
  readonly resumeCompactionTokens: number | null;
  readonly usageLimitsKey: string | null;
  readonly usageLimitsOffered: boolean;
  readonly openUsageLimits: UsageLimitsPanel["open"];
  readonly clearUsageLimitsFor: UsageLimitsPanel["clearFor"];
  readonly needsLoadBalancing: boolean;
  readonly loadBalancing: DraftEnvironmentRouting["loadBalancing"];
  readonly refreshBeforeSend: DraftEnvironmentRouting["refreshBeforeSend"];
  readonly readPendingEnvironmentChange: DraftEnvironmentRouting["readPendingEnvironmentChange"];
  readonly pendingApprovals: PendingThreadSendState["pendingApprovals"];
  readonly respondingRequestIds: PendingThreadSendState["respondingRequestIds"];
  readonly activePendingUserInput: PendingThreadSendState["activePendingUserInput"];
  readonly onAdvanceActivePendingUserInput: PendingThreadSendState["onAdvanceActivePendingUserInput"];
  readonly onRespondToApproval: PendingThreadSendState["onRespondToApproval"];
  readonly beginLocalDispatch: LocalDispatchActions["beginLocalDispatch"];
  readonly resetLocalDispatch: LocalDispatchActions["resetLocalDispatch"];
  readonly beginWorktreeSetup: ReturnType<typeof useWorktreeSetup>["begin"];
  readonly captureDraftHeroComposerRect: () => void;
  readonly setDockedDraftHeroThreadKey: Dispatch<SetStateAction<string | null>>;
  readonly setSetupQueueSendThreadKey: Dispatch<SetStateAction<string | null>>;
  readonly setOptimisticUserMessages: Dispatch<SetStateAction<ChatMessage[]>>;
  /** Takes ownership of, and later releases, an optimistic message's blob previews. */
  readonly optimisticBlobPreviews: {
    readonly track: (message: ChatMessage) => void;
    readonly release: (message: ChatMessage) => void;
  };
  readonly setFeedbackSubmissionsByThreadKey: Dispatch<
    SetStateAction<Record<string, ReadonlyArray<CodexFeedbackSubmission>>>
  >;
  readonly setThreadError: ReturnType<typeof makeThreadErrorSetter>;
  readonly setKeepFullHistory: (threadKey: string, keep: boolean) => void;
  readonly acknowledgeActiveThreadWoke: () => void;
  /** Resolves true once the side chat started and got the message. */
  readonly onSideChat?: ((message: SideChatMessage | undefined) => Promise<boolean>) | undefined;
  /** Refuses `/side` with this reason and keeps the draft. */
  readonly sideChatDisabledReason: string | null;
  readonly handleNewThreadInActiveProject: () => void;
  readonly persistThreadSettingsForNextTurn: (input: {
    threadId: ThreadId;
    createdAt: string;
    assertCurrent?: () => void;
    modelSelection?: ModelSelection;
    branch?: string;
    runtimeMode: RuntimeMode;
    interactionMode: ProviderInteractionMode;
  }) => Promise<AtomCommandResult<void, unknown>>;
  /** Links a checked-out pull request to its thread; best effort, failures only logged. */
  readonly linkCheckoutPullRequest: (threadRef: ScopedThreadRef, url: string) => void;
}

/**
 * A send captures its context before it yields. The draft clears when its optimistic message
 * shows and comes back if the send fails.
 */
export function useComposerSend(input: ComposerSendInput) {
  const m = useStableCallback(useMessages());
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const {
    environmentId,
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
    freshSessionAvailable,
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
    optimisticBlobPreviews,
    setFeedbackSubmissionsByThreadKey,
    setThreadError,
    setKeepFullHistory,
    acknowledgeActiveThreadWoke,
    onSideChat,
    sideChatDisabledReason,
    handleNewThreadInActiveProject,
    persistThreadSettingsForNextTurn,
    linkCheckoutPullRequest,
  } = input;
  const { serverProjection, hasHeldQueuedRuns, captureSendReadingPosition, frameSubmittedMessage } =
    input;
  const linkedEnvironments = useLinkedEnvironments(environmentId);
  const handleNewThread = useNewThreadHandler();
  const navigate = useNavigate();
  const clientSettingsHydrated = useClientSettingsHydrated();
  const startThreadTurn = useOrchestrationCommand(startComposerTurn, {
    reportFailure: false,
  });
  const uploadThreadFeedback = useOrchestrationCommand(threadEnvironment.uploadFeedback, {
    reportFailure: false,
  });
  const refreshLocalStatus = useAtomCommand(vcsEnvironment.refreshLocalStatusForPicker, {
    reportFailure: false,
  });
  const setComposerDraftPrompt = useComposerDraftStore((store) => store.setPrompt);
  const clearComposerDraftContent = useComposerDraftStore((store) => store.clearComposerContent);
  const sendToMultipleModels = useMultipleModelSend({
    environmentId,
    routeThreadKey,
    currentRouteThreadKeyRef,
    draftId,
    composerDraftTarget,
    composerRef,
    promptRef,
    startFromOrigin,
    worktreeRepositories,
    resetLocalDispatch,
    setThreadError,
  });
  const { sendInFlight: sendInFlightRef } = draftSendState(routeThreadKey);
  const getDraftSession = useComposerDraftStore((store) => store.getDraftSession);
  const setLogicalProjectDraftThreadId = useComposerDraftStore(
    (store) => store.setLogicalProjectDraftThreadId,
  );
  const activeProjectRef = activeProject
    ? scopeProjectRef(activeProject.environmentId, activeProject.id)
    : null;
  const updateThreadMetadata = useOrchestrationCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });
  const notSentToastId = `chat-send-draft-not-sent:${draftId}`;
  const composerSendGenerationRef = useRef(0);
  const environmentUnavailableSendToastSlotRef = useRef(0);
  // A send awaits uploads before it declines, so it reads the approvals pending by then.
  const pendingApprovalsRef = useRef(pendingApprovals);
  const respondingRequestIdsRef = useRef(respondingRequestIds);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors approvals into refs that an async send reads after awaiting uploads
  useLayoutEffect(() => {
    pendingApprovalsRef.current = pendingApprovals;
    respondingRequestIdsRef.current = respondingRequestIds;
  }, [pendingApprovals, respondingRequestIds]);

  // SCIENT-FORK:START — shared approval guard for Scient send paths.
  const declineApprovalsForSend = async ({
    sendCtx,
    pendingApprovalIdsAtSend,
    promptAtSend,
    promptForSend = promptAtSend,
    annotationImageId,
    replyTo = null,
  }: {
    sendCtx: ReturnType<ChatComposerHandle["getSendContext"]>;
    pendingApprovalIdsAtSend: ReturnType<
      ChatComposerHandle["getSendContext"]
    >["shownPendingApprovalIds"];
    promptAtSend: string;
    promptForSend?: string;
    annotationImageId?: string | undefined;
    replyTo?: ResponseContextRecord | null;
  }) => {
    const imageIds = sendCtx.images.map((image) => image.id);
    const fileIds = sendCtx.files.map((file) => file.id);
    const attachmentIds = [...imageIds, ...fileIds];
    const annotationIds =
      annotationImageId && !imageIds.includes(annotationImageId)
        ? [...imageIds, annotationImageId, ...fileIds]
        : attachmentIds;
    const sameIds = (left: ReadonlyArray<string>, right: ReadonlyArray<string>) =>
      left.length === right.length && left.every((id, index) => id === right[index]);
    const result = await declineShownApprovalsBeforeSend({
      shownApprovalIds: sendCtx.shownPendingApprovalIds,
      pendingApprovalIdsAtSend,
      readPendingApprovals: () => pendingApprovalsRef.current,
      readRespondingIds: () => respondingRequestIdsRef.current,
      readDraft: () => useComposerDraftStore.getState().getComposerDraft(composerDraftTarget),
      isCurrentSend: () => {
        if (
          currentRouteThreadKeyRef.current !== routeThreadKey ||
          composerRef.current?.hasPendingAttachments() === true
        )
          return false;
        const current = composerRef.current?.getSendContext();
        if (!current) return false;
        const currentIds = [...current.images, ...current.files].map((attachment) => attachment.id);
        // The reply is not in the prompt, so cancelling or changing it is checked on its own.
        const liveReply =
          useComposerDraftStore.getState().getComposerDraft(composerDraftTarget)?.replyTo ?? null;
        return (
          (promptRef.current === promptAtSend || promptRef.current === promptForSend) &&
          (sameIds(currentIds, attachmentIds) || sameIds(currentIds, annotationIds)) &&
          liveReply === replyTo
        );
      },
      respond: onRespondToApprovalStable,
    });
    if (result === "ready") return true;
    setDockedDraftHeroThreadKey((key) => (key === activeThreadKey ? null : key));
    const notice = approvalRedirectNotice(result, m);
    if (notice !== null) {
      toastManager.add({
        type: "info",
        title: notice,
        description: m(msg("Send again when it's ready.")),
      });
    }
    return false;
  };
  // SCIENT-FORK:END

  // After a wait the composer can show another draft: another thread's, a question's answer, or a
  // queued message opened for an edit. Then only the store takes the prompt.
  const writeToEditor = (
    prompt: string,
    cursorState?: { readonly cursor: number; readonly detectTrigger: boolean },
  ) => {
    const composer = composerRef.current;
    if (composer?.getAttachmentTargetKey() !== composerTargetKey(composerDraftTarget)) return false;
    promptRef.current = prompt;
    composer.resetCursorState({ prompt, ...cursorState });
    return true;
  };
  // SCIENT-FORK:START — resume admission tracking after a reload or notification dismissal.
  const recovery = useComposerDraftStore(
    (state) => state.getComposerDraft(composerDraftTarget)?.unconfirmedSend,
  );
  const clearRecovered = useStableCallback(() => {
    const current = useComposerDraftStore.getState().getComposerDraft(composerDraftTarget);
    if (!current?.unconfirmedSend || current.unconfirmedSend !== recovery) return;
    const composer = composerRef.current;
    if (
      composer?.getAttachmentTargetKey() === composerTargetKey(composerDraftTarget) &&
      (promptRef.current !== current.prompt || composer.hasPendingAttachments())
    )
      return;
    clearComposerDraftContent(composerDraftTarget, { sent: true });
    writeToEditor("");
    flushComposerDraftPersistence();
    releaseDraftAttachments([...current.images, ...current.files]);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- watch only the restored message on its original thread
  useLayoutEffect(() => {
    if (
      !recovery ||
      typeof composerDraftTarget === "string" ||
      recovery.target !== composerTargetKey(composerDraftTarget)
    )
      return;
    return watchRestoredSubmission(composerDraftTarget, recovery.messageId, clearRecovered);
  }, [composerDraftTarget, recovery, clearRecovered]);
  // SCIENT-FORK:END
  // This render's send; a dictation that finishes after its thread left the screen still sends
  // through it, so it keeps the thread and draft it was dictated for.
  const sendFromRender = async (
    e?: { preventDefault: () => void },
    dispatchMode: ComposerDispatchMode = "auto",
    submissionIntent: ComposerSubmissionIntent = "foreground",
    directAnnotation?: {
      annotation: PreviewAnnotationPayload;
      image: ComposerImageAttachment | null;
    },
    // SCIENT-FORK:START — explicit steer bypasses normal server admission; targetAgent skips room routing.
    options?: {
      steer?: boolean;
      directPrompt?: string;
      targetAgent?: boolean;
      admission?: Receipt;
    },
    // SCIENT-FORK:END
  ) => {
    e?.preventDefault();
    // What the user pressed send on; uploads below can take a while, and a redirect must not
    // decline approvals for a draft that changed meanwhile.
    let promptAtSend = promptRef.current;
    // The composer and its prompt belong to whichever thread is on screen.
    const isCurrentRouteThread = () => currentRouteThreadKeyRef.current === routeThreadKey;
    const pendingApprovalIdsAtSend = pendingApprovalsRef.current.map(
      (approval) => approval.requestId,
    );
    // SCIENT-FORK:START — the reading position and direct prompt are captured before any await.
    const directPrompt = options?.directPrompt?.trim() || null;
    const readingPositionAtSend = captureSendReadingPosition();
    // SCIENT-FORK:END
    // A direct prompt sends only its own text, so it never saves the queued message being edited.
    const savesQueuedEdit = queuedRunEdit.isEditing && directPrompt === null;
    // SCIENT-FORK:START — a shown approval does not hold `/fork` back: Scient forks the running turn.
    const fork =
      !queuedRunEdit.isEditing && !activePendingUserInput && isForkComposerCommand(promptAtSend);
    // SCIENT-FORK:END
    if (
      (fork ||
        (usageLimitsOffered && usageLimitsKey !== null && isUsageLimitsCommand(promptAtSend))) &&
      !directAnnotation &&
      directPrompt === null &&
      !draftHasNonPromptContent(composerDraftTarget) &&
      countPreparingComposerImages(composerTargetKey(composerDraftTarget)) === 0
    ) {
      const clearCommand = () => {
        if (
          fork &&
          (promptRef.current !== promptAtSend ||
            draftHasNonPromptContent(composerDraftTarget) ||
            countPreparingComposerImages(composerTargetKey(composerDraftTarget)) > 0)
        )
          return false;
        setComposerDraftPrompt(composerDraftTarget, "");
        if (isCurrentRouteThread()) {
          promptRef.current = "";
          composerRef.current?.resetCursorState();
        }
        return true;
      };
      if (!fork) {
        if (openUsageLimits()) clearCommand();
        return;
      }
      if (!isCurrentRouteThread() || !onForkLatest) {
        toastManager.add({ type: "info", title: m(FORK_UNAVAILABLE) });
        return;
      }
      await onForkLatest(clearCommand);
      return;
    }

    // Capture before queue recovery yields: submitting releases the typing hold,
    // but a revealed question must not replace this draft's attachment snapshot.
    // Read before any wait; the composer on screen may belong to another thread after it.
    let sendCtx = composerRef.current?.getSendContext();
    // `/side` beats an open question and a plan follow-up, which would send the text to main.
    const sideChatCommand =
      sendCtx && !directAnnotation && directPrompt === null && !queuedRunEdit.isEditing
        ? parseSideChatCommand(promptAtSend)
        : null;
    const answeringQuestion =
      Boolean(activePendingUserInput) && sendCtx?.answeringPendingUserInput !== false;
    const startsSideChat =
      onSideChat !== undefined && sideChatCommand !== null && sideChatDisabledReason === null;
    // An answer responds to the open request rather than starting a turn, so the new-message
    // guards below (loading, busy, provider) must not swallow it.
    if (answeringQuestion && !startsSideChat && !directAnnotation) {
      if (readEnvironmentScope(environmentId, AuthOrchestrationOperateScope) && activeThread) {
        onAdvanceActivePendingUserInput();
      }
      return;
    }

    const notifyDirectAnnotationAttached = () => {
      if (!directAnnotation) return;
      toastManager.add(
        stackedThreadToast({
          type: "info",
          title: m(msg("Annotation attached to draft")),
          description: m(
            msg("Sending is unavailable right now. Finish the current action, then send."),
          ),
        }),
      );
    };
    // SCIENT-FORK:START — a draft send that cannot start yet says why instead of doing nothing.
    const sendBlockedReason = !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)
      ? m(msg("This connection cannot change threads."))
      : // Saving a queued edit is fine; steering or restarting with it starts a turn.
        input.workspaceMissing &&
          (!queuedRunEdit.isEditing || dispatchMode === "steer" || dispatchMode === "restart")
        ? m(msg("Workspace folder missing"))
        : isRevertingCheckpoint
          ? m(msg("Rewinding conversation"))
          : !clientSettingsHydrated
            ? m(msg("Loading settings"))
            : threadDetailLoading
              ? m(msg("Messages loading"))
              : readPendingEnvironmentChange() !== null
                ? m(msg("Preparing machine"))
                : feedbackUploadsInFlightRef.current.has(routeThreadKey)
                  ? m(msg("Sending feedback"))
                  : null;
    if (sendBlockedReason !== null || !activeThread) {
      if (directAnnotation) {
        notifyDirectAnnotationAttached();
      } else if (
        sendBlockedReason !== null &&
        (promptAtSend.trim().length > 0 || draftHasNonPromptContent(composerDraftTarget))
      ) {
        notifyComposerSendBlocked(sendBlockedReason, m);
      }
      return;
    }
    // SCIENT-FORK:END
    if ((isSendBusy && !sendQueuesBehindSetup) || sendInFlightRef.current) {
      if (directAnnotation) {
        notifyDirectAnnotationAttached();
      } else if (
        promptAtSend.trim().length > 0 ||
        draftHasNonPromptContent(composerDraftTarget) ||
        countPreparingComposerImages(composerTargetKey(composerDraftTarget)) > 0
      ) {
        toastManager.add(
          stackedThreadToast({
            type: "info",
            title: m(msg("Still sending your previous message.")),
            description: m(msg("Send again once it goes through or fails.")),
          }),
        );
      }
      return;
    }
    if (!sendCtx || sendCtx.pendingAttachments) return;
    // Where side chats are unavailable, `/side` text can still be a literal answer.
    if (sideChatDisabledReason !== null && sideChatCommand && !answeringQuestion) {
      toastManager.add(
        stackedThreadToast({
          type: "warning",
          title: m(msg("Side chat not started")),
          description: sideChatDisabledReason,
        }),
      );
      return;
    }
    // SCIENT-FORK:START — a direct prompt sends only its own text, so it never waits for the
    // draft's images; a send that waited may finish after its thread left the screen.
    const heldForImages =
      directAnnotation || directPrompt !== null ? null : holdComposerSend(composerDraftTarget);
    let releasedFromImageHold = false;
    // SCIENT-FORK:END
    if (heldForImages) {
      if ((await heldForImages).status === "cancelled") return;
      // SCIENT-FORK: work claimed during the wait, such as a dropped thread's transcript, blocks it.
      if (notifyIfDraftWorkPending(composerTargetKey(composerDraftTarget), m)) return;
      // SCIENT-FORK: the held send was pressed on its thread; leaving afterwards does not cancel it.
      releasedFromImageHold = true;
      const draftAfterHold = useComposerDraftStore.getState().getComposerDraft(composerDraftTarget);
      if (!draftAfterHold) return;
      promptAtSend = draftAfterHold.prompt;
      if (sendCtx) {
        sendCtx = {
          ...sendCtx,
          prompt: promptAtSend,
          images: draftAfterHold.images,
          files: draftAfterHold.files,
          terminalContexts: draftAfterHold.terminalContexts,
          previewAnnotations: draftAfterHold.previewAnnotations,
          reviewComments: draftAfterHold.reviewComments,
          threadContexts: draftAfterHold.threadContexts,
          environmentContexts: draftAfterHold.environmentContexts,
        };
      }
    }
    const startDraftAttachmentUploads = (
      attachments: ReadonlyArray<ComposerImageAttachment | ComposerFileAttachment>,
    ) => {
      for (const attachment of attachments) {
        const upload =
          readAttachmentUpload(attachment.id)?.status === "failed"
            ? retryAttachmentUpload
            : startAttachmentUpload;
        upload({ environmentId, image: attachment, draftTarget: composerDraftTarget });
      }
    };
    const warnStrandedThreadContext = (
      text: string,
      records: ReadonlyArray<ThreadContextRecord>,
    ) => {
      const strandedThread = threadContextsOutsideEnvironment({
        text,
        records,
        environmentId,
        linkedEnvironments,
      })[0];
      if (!strandedThread) return false;
      const owner =
        readEnvironmentPresentation(strandedThread.environmentId)?.entry.target.label ?? null;
      toastManager.add(
        stackedThreadToast({
          type: "warning",
          title: m(msg("Attached thread is on another machine")),
          description:
            owner === null
              ? m(
                  msg`This machine's agent can't read "${{ title: strandedThread.title }}". Remove it, or switch back to its machine to send.`,
                )
              : m(
                  msg`This machine's agent can't read "${{ title: strandedThread.title }}". Remove it, or switch back to ${{ owner }} to send.`,
                ),
        }),
      );
      return true;
    };
    if (onSideChat && sideChatCommand && sideChatDisabledReason === null) {
      const replyTo =
        useComposerDraftStore.getState().getComposerDraft(composerDraftTarget)?.replyTo ?? null;
      const prompt = withReplyReference(sideChatCommand.prompt, replyTo);
      const { sendableTerminalContexts, hasSendableContent } = deriveComposerSendState({
        prompt,
        imageCount: sendCtx.images.length + sendCtx.files.length,
        terminalContexts: sendCtx.terminalContexts,
        elementContextCount:
          (replyTo === null ? 0 : 1) +
          sendCtx.previewAnnotations.length +
          sendCtx.reviewComments.length +
          sendCtx.threadContexts.length +
          sendCtx.environmentContexts.length,
      });
      // An answer's text and attachments live in the question's draft, apart from this one.
      if (
        sendCtx.answeringPendingUserInput &&
        (replyTo !== null ||
          sendCtx.images.length > 0 ||
          sendCtx.files.length > 0 ||
          sendableTerminalContexts.length > 0 ||
          sendCtx.previewAnnotations.length > 0 ||
          sendCtx.reviewComments.length > 0 ||
          sendCtx.threadContexts.length > 0 ||
          sendCtx.environmentContexts.length > 0)
      ) {
        toastManager.add(
          stackedThreadToast({
            type: "warning",
            title: m(msg("Side chat not started")),
            description: m(msg("Remove the attachments and context, then send it again.")),
          }),
        );
        return;
      }
      if (warnStrandedThreadContext(prompt, sendCtx.threadContexts)) return;
      const snapshot = snapshotComposerSend({
        ...sendCtx,
        prompt,
        sendableTerminalContexts,
        replyTo,
        agentOnly:
          useComposerDraftStore.getState().getComposerDraft(composerDraftTarget)?.agentOnly ===
          true,
      });
      const capabilities = liveAttachmentCapabilities(environmentId, snapshot.files, m);
      if (capabilities.fileBlockReason !== null) {
        setThreadError(activeThread.id, capabilities.fileBlockReason);
        return;
      }
      const targetAtSend = composerRef.current?.getAttachmentTargetKey();
      const sendsDraft = hasSendableContent && !sendCtx.answeringPendingUserInput;
      // SCIENT-FORK: bare `/side` opens an empty side chat without a model; a prompt needs one.
      if (hasSendableContent && sendCtx.needsModelSetup) {
        composerRef.current?.showModelSetup?.();
        return;
      }
      sendInFlightRef.current = true;
      if (capabilities.supportsAttachmentUploads) startDraftAttachmentUploads(snapshot.attachments);
      const wasFollowUpDraft = sendsDraft && isFollowUpDraft(composerDraftTarget);
      // Cleared at send, like a regular message, so nothing in it can change or vanish mid-start.
      if (sendsDraft) {
        clearComposerDraftContent(composerDraftTarget, { sent: true }); // SCIENT-FORK: side chat send.
        writeToEditor("");
      }
      const started = await settlePromise(async () => {
        if (!hasSendableContent) return onSideChat(undefined);
        const attachments = await prepareTurnAttachments({
          environmentId,
          attachments: snapshot.attachments,
          usesAttachmentUploads: capabilities.supportsAttachmentUploads,
          draftTarget: composerDraftTarget,
        });
        // `onSideChat` forks the thread on screen, which may have changed during the upload.
        if (currentRouteThreadKeyRef.current !== routeThreadKey) return false;
        const attachmentIds = boundAttachmentIds(attachments, snapshot.attachments);
        return onSideChat({
          attachments,
          // In-place image edits retain the draft id but change the cached byte fingerprint.
          draftAttachments: snapshot.attachments.map((attachment) =>
            attachment.type === "image" ? { id: composerImageDedupKey(attachment) } : attachment,
          ),
          ...withMessageContext({
            text: snapshot.messageText || ATTACHMENT_ONLY_BOOTSTRAP_PROMPT,
            context: buildMessageContext({
              ...snapshot,
              attachments: snapshot.attachments.map((attachment, index) => ({
                attachment,
                attachmentId: attachmentIds[index]!,
              })),
            }),
          }),
          titleSeed: deriveComposerSendTitle(snapshot, m),
        });
      }).finally(() => {
        sendInFlightRef.current = false;
      });
      const startedOk = started._tag === "Success" && started.value;
      if (started._tag === "Failure") {
        const error = squashAtomCommandFailure(started);
        setThreadError(
          activeThread.id,
          error instanceof Error ? error.message : m(msg("Could not start a side chat.")),
        );
      }
      if (sendsDraft) {
        if (startedOk && capabilities.supportsAttachmentUploads) {
          releaseDraftAttachments(snapshot.attachments);
        }
        // A restore clones the images first, so the sent previews can go either way.
        if (!startedOk) {
          const hadNewDraft = composerDraftHasUserContent(
            useComposerDraftStore.getState().getComposerDraft(composerDraftTarget),
          );
          restoreComposerDraft(composerDraftTarget, { ...snapshot, draftText: promptAtSend });
          if (wasFollowUpDraft && !hadNewDraft) markFollowUpDraft(composerDraftTarget);
        }
        for (const image of snapshot.images) {
          if (image.previewUrl.startsWith("blob:")) URL.revokeObjectURL(image.previewUrl);
        }
        if (!startedOk) {
          writeToEditor(
            useComposerDraftStore.getState().getComposerDraft(composerDraftTarget)?.prompt ??
              promptAtSend,
          );
        }
        return;
      }
      // Answering a question, the composer shows the answer, which lives apart from this draft.
      if (startedOk && currentRouteThreadKeyRef.current === routeThreadKey) {
        if (sendCtx.answeringPendingUserInput) {
          const composer = composerRef.current;
          if (
            composer &&
            composer.getAttachmentTargetKey() === targetAtSend &&
            promptRef.current === promptAtSend
          ) {
            composer.clearPendingAnswer();
          }
          return;
        }
        if (promptRef.current === promptAtSend) {
          setComposerDraftPrompt(composerDraftTarget, "");
          promptRef.current = "";
        }
        composerRef.current?.resetCursorState();
      }
      return;
    }
    const approvalFeedbackTarget =
      directPrompt === null && !directAnnotation
        ? pendingApprovalsRef.current.find(
            (approval) =>
              approval.responseCapability === "live" &&
              approval.supportsFeedback &&
              approval.requestId === sendCtx.shownPendingApprovalIds[0],
          )
        : undefined;
    const threadContextsAtSend = referencedThreadContexts(sendCtx);
    const draftSnapshotForSend = useComposerDraftStore
      .getState()
      .getComposerDraft(composerDraftTarget);
    const runtimeMode = draftSnapshotForSend?.runtimeMode ?? activeThread.runtimeMode;
    // A send that cleared its draft owns its content; later typing or navigation cannot cancel it.
    let draftClearedForSend = false;
    const isCurrentDraft = () =>
      draftClearedForSend ||
      // A send held for its images may finish after the thread left the screen; only its draft
      // must be unchanged.
      ((releasedFromImageHold || isCurrentRouteThread()) &&
        (directPrompt !== null ||
          composerSubmissionMatchesDraft(
            draftSnapshotForSend,
            useComposerDraftStore.getState().getComposerDraft(composerDraftTarget),
          )));
    const assertCurrentDraft = () => {
      if (!isCurrentDraft())
        throw new Error("Your draft changed or you left this thread. Send again when ready.");
    };
    const steerRequested =
      options?.steer === true ||
      (dispatchMode === "steer" && (sendCtx?.shownPendingApprovalIds.length ?? 0) > 0);
    // SCIENT-FORK:START — do not silently turn an explicit action into a different retry.
    const originalSubmission =
      directPrompt === null && !directAnnotation
        ? restoredSubmission(
            draftSnapshotForSend,
            composerTargetKey(scopeThreadRef(environmentId, activeThread.id)),
          )
        : undefined;
    if (
      originalSubmission &&
      // A retry of an old operation must never answer or decline a new approval.
      (sendCtx.shownPendingApprovalIds.length > 0 ||
        (options?.steer === true && originalSubmission.delivery !== "steer") ||
        (submissionIntent === "alternate" && dispatchMode !== originalSubmission.delivery) ||
        sendCtx?.multipleModelSelections != null)
    ) {
      setThreadError(
        activeThread.id,
        m(
          msg(
            "Delivery is unconfirmed. Check the conversation and queue before changing how you send this draft.",
          ),
        ),
      );
      return;
    }
    // SCIENT-FORK:END
    sendInFlightRef.current = true;
    await (async () => {
      try {
        if (needsLoadBalancing) {
          toastManager.add({
            type: "warning",
            ...loadBalancingSendWarning(
              {
                pending: loadBalancing.pending,
                threadContexts: threadContextsAtSend,
                candidateEnvironmentIds: logicalProjectEnvironments.map(
                  (candidate) => candidate.environmentId,
                ),
                draftEnvironmentId: environmentId,
                linkedEnvironments,
              },
              m,
            ),
          });
          return;
        }
        if (activeEnvironmentUnavailable) {
          const toastSlot = environmentUnavailableSendToastSlotRef.current;
          environmentUnavailableSendToastSlotRef.current =
            (toastSlot + 1) % ENVIRONMENT_UNAVAILABLE_SEND_TOAST_TRAIL_SIZE;
          toastManager.add({
            ...stackedThreadToast({
              type: "warning",
              title: m(msg("Not connected: message not sent")),
              description: m(
                msg("Reconnecting to the environment. Try again once it is connected."),
              ),
            }),
            id: `chat-send-environment-unavailable:${toastSlot}`,
          });
          return;
        }
        if (activePendingUserInput && sendCtx?.answeringPendingUserInput !== false) {
          if (directAnnotation) {
            notifyDirectAnnotationAttached();
            return;
          }
          onAdvanceActivePendingUserInput();
          return;
        }
        if (!sendCtx || sendCtx.pendingAttachments) {
          notifyDirectAnnotationAttached();
          return;
        }
        const multipleModelSelections =
          directPrompt === null ? sendCtx.multipleModelSelections : null;
        const multipleModelBlock =
          multipleModelSelections === null
            ? null
            : multipleModelSendBlock({
                selectionCount: multipleModelSelections.length,
                serverSupportsWorktreeBootstrap:
                  readEnvironmentPresentation(environmentId)?.serverConfig?.environment.capabilities
                    .requiredWorktreeBootstrap === true,
                isLocalDraftThread,
                hasProject: Boolean(activeProject),
                isGitRepo,
                branch: activeThreadBranch,
              });
        if (multipleModelBlock === "server-outdated") {
          setThreadError(
            activeThread.id,
            m(msg("Update this server before starting multiple models.")),
          );
          return;
        }
        if (multipleModelBlock === "needs-new-git-thread") {
          toastManager.add(
            stackedThreadToast({
              type: "warning",
              title: m(msg("Choose models and a base branch")),
              description: m(
                msg(
                  "Multiple models need a new thread in a Git project. Each gets its own worktree.",
                ),
              ),
            }),
          );
          return;
        }
        const {
          images: sendContextImages,
          files: composerFiles,
          terminalContexts: composerTerminalContexts,
          previewAnnotations: sendContextPreviewAnnotations,
          reviewComments: composerReviewComments,
          threadContexts: sendContextThreadContexts,
          environmentContexts: sendContextEnvironmentContexts,
          selectedProvider: ctxSelectedProvider,
          selectedModel: ctxSelectedModel,
          selectedProviderModels: ctxSelectedProviderModels,
          selectedPromptEffort: ctxSelectedPromptEffort,
          selectedModelSelection: ctxSelectedModelSelection,
        } = sendCtx;
        // SCIENT-FORK:START — a direct prompt (e.g. a queue steer) sends only its own text.
        const composerThreadContexts = directPrompt === null ? sendContextThreadContexts : [];
        const composerEnvironmentContexts =
          directPrompt === null ? sendContextEnvironmentContexts : [];
        const effectiveSendContextImages = directPrompt === null ? sendContextImages : [];
        const effectiveComposerFiles = directPrompt === null ? composerFiles : [];
        const effectiveComposerTerminalContexts =
          directPrompt === null ? composerTerminalContexts : [];
        const effectivePreviewAnnotations =
          directPrompt === null ? sendContextPreviewAnnotations : [];
        const effectiveReviewComments = directPrompt === null ? composerReviewComments : [];
        // SCIENT-FORK:END
        const { images: composerImages, previewAnnotations: composerPreviewAnnotations } =
          mergeDirectPreviewAnnotation({
            images: effectiveSendContextImages,
            fileCount: effectiveComposerFiles.length,
            previewAnnotations: effectivePreviewAnnotations,
            direct: directAnnotation,
          });
        // A direct "send annotation" writes the draft and sends in the same tick; the reference
        // must be in the text now, not after the next render.
        const draftPrompt =
          directPrompt ??
          (directAnnotation
            ? ensureInlineContextReferences(sendCtx.prompt, [
                previewAnnotationContextReference(directAnnotation.annotation),
              ])
            : sendCtx.prompt);
        // SCIENT-FORK: a direct prompt sends only its own text, so it carries no reply.
        const replyTo = directPrompt === null ? (draftSnapshotForSend?.replyTo ?? null) : null;
        const promptForSend = withReplyReference(draftPrompt, replyTo);
        if (warnStrandedThreadContext(promptForSend, composerThreadContexts)) return;
        if (savesQueuedEdit) {
          if (!sendCtx.providerAvailable) {
            return;
          }
          // A queued message stays in its thread, so saving `/side` would send it to main.
          if (!directAnnotation && parseSideChatCommand(promptAtSend)) {
            toastManager.add(
              stackedThreadToast({
                type: "warning",
                title: m(msg("Queued message not updated")),
                description: m(
                  msg(
                    "A queued message can't move to a side chat. Remove /side or /btw to save it.",
                  ),
                ),
              }),
            );
            return;
          }
          // Edit mode repurposes the composer: sending saves the queued message
          // in place instead of dispatching a new turn.
          await queuedRunEdit.saveEdit(
            {
              modelSelection: ctxSelectedModelSelection,
              prompt: promptForSend,
              images: composerImages,
              files: effectiveComposerFiles,
              terminalContexts: effectiveComposerTerminalContexts,
              reviewComments: effectiveReviewComments,
              previewAnnotations: composerPreviewAnnotations,
              threadContexts: composerThreadContexts,
              environmentContexts: composerEnvironmentContexts,
              replyTo,
            },
            setThreadError,
            { dispatchMode, submissionIntent },
          );
          return;
        }
        const {
          trimmedPrompt: trimmed,
          sendableTerminalContexts: sendableComposerTerminalContexts,
          expiredTerminalContextCount,
          hasSendableContent,
        } = deriveComposerSendState({
          prompt: promptForSend,
          imageCount: composerImages.length + effectiveComposerFiles.length,
          terminalContexts: effectiveComposerTerminalContexts,
          elementContextCount:
            composerPreviewAnnotations.length +
            effectiveReviewComments.length +
            composerThreadContexts.length +
            composerEnvironmentContexts.length,
        });
        // `/clear` arms a fresh session for the next message, as upstream does.
        if (
          freshSessionAvailable &&
          !directAnnotation &&
          directPrompt === null &&
          composerImages.length === 0 &&
          effectiveComposerFiles.length === 0 &&
          sendableComposerTerminalContexts.length === 0 &&
          composerPreviewAnnotations.length === 0 &&
          effectiveReviewComments.length === 0 &&
          replyTo === null &&
          isClearComposerCommand(trimmed)
        ) {
          armFreshSession(routeThreadKey);
          clearComposerDraftContent(composerDraftTarget);
          writeToEditor("");
          return;
        }
        // SCIENT-FORK:START — `/feedback [words]` opens "Send feedback to Scient" with the words
        // as the message; Codex's own command is `/feedback-openai` here.
        const scientFeedbackAvailable = feedbackAvailable();
        const scientFeedbackCommand =
          scientFeedbackAvailable && !directAnnotation && directPrompt === null
            ? parseScientFeedbackCommand(trimmed)
            : null;
        if (
          scientFeedbackCommand &&
          (composerImages.length > 0 ||
            effectiveComposerFiles.length > 0 ||
            sendableComposerTerminalContexts.length > 0 ||
            composerPreviewAnnotations.length > 0 ||
            effectiveReviewComments.length > 0)
        ) {
          // Never let feedback meant for the Scient team reach the model as a prompt.
          toastManager.add(
            stackedThreadToast({
              type: "warning",
              title: m(msg("Remove the attachments to send feedback")),
              description: m(
                msg(
                  "/feedback opens Send feedback to Scient, where you can add a screenshot or logs.",
                ),
              ),
            }),
          );
          return;
        }
        if (scientFeedbackCommand) {
          clearComposerDraftContent(composerDraftTarget);
          if (replyTo) useComposerDraftStore.getState().setReplyTo(composerDraftTarget, replyTo);
          writeToEditor("");
          requestFeedback({
            source: "slash-command",
            ...(isServerThread
              ? { threadRef: scopeThreadRef(activeThread.environmentId, activeThread.id) }
              : {}),
            ...(scientFeedbackCommand.message ? { message: scientFeedbackCommand.message } : {}),
          });
          return;
        }
        const codexFeedbackText = scientFeedbackAvailable
          ? codexOpenAiFeedbackText(trimmed)
          : trimmed;
        // SCIENT-FORK:END
        // Read once: an arm made while this send is in flight belongs to the next message.
        const freshArm = freshSessionAvailable ? readFreshSessionArm(routeThreadKey) : undefined;
        const feedbackCommand =
          directPrompt === null &&
          ctxSelectedProvider === "codex" &&
          composerImages.length === 0 &&
          effectiveComposerFiles.length === 0 &&
          sendableComposerTerminalContexts.length === 0 &&
          composerPreviewAnnotations.length === 0 &&
          effectiveReviewComments.length === 0 &&
          codexFeedbackText !== null
            ? parseCodexFeedbackCommand(codexFeedbackText)
            : null;
        if (feedbackCommand && multipleModelSelections === null) {
          if (!isServerThread || activeThread.activeProviderThreadId === null) {
            toastManager.add(
              stackedThreadToast({
                type: "warning",
                title: m(msg("Start a Codex thread first")),
                description: m(msg("Send a message before you submit feedback.")),
              }),
            );
            return;
          }
          feedbackUploadsInFlightRef.current.add(routeThreadKey);
          const feedbackAttempt = await settlePromise(async () => {
            await submitCodexFeedback(
              {
                submission: {
                  id: newMessageId(),
                  command: trimmed,
                  createdAt: new Date().toISOString(),
                },
                clearDraft: () => {
                  const wasFollowUpDraft = isFollowUpDraft(composerDraftTarget);
                  clearComposerDraftContent(composerDraftTarget);
                  if (replyTo)
                    useComposerDraftStore.getState().setReplyTo(composerDraftTarget, replyTo);
                  if (wasFollowUpDraft) markFollowUpDraft(composerDraftTarget);
                  writeToEditor("");
                },
                onUpdate: (submission) => {
                  setFeedbackSubmissionsByThreadKey((current) => {
                    const existing = current[routeThreadKey] ?? [];
                    const found = existing.some((entry) => entry.id === submission.id);
                    return {
                      ...current,
                      [routeThreadKey]: found
                        ? existing.map((entry) => (entry.id === submission.id ? submission : entry))
                        : [...existing, submission],
                    };
                  });
                },
                upload: () =>
                  uploadThreadFeedback({
                    environmentId: activeThread.environmentId,
                    input: { threadId: activeThread.id, ...feedbackCommand },
                  }),
              },
              m,
            );
          });
          feedbackUploadsInFlightRef.current.delete(routeThreadKey);
          if (feedbackAttempt._tag === "Failure") {
            setThreadError(
              activeThread.id,
              chatActionErrorMessage(squashAtomCommandFailure(feedbackAttempt), m),
            );
          }

          return;
        }
        if (!hasSendableContent) {
          if (expiredTerminalContextCount > 0) {
            const toastCopy = buildExpiredTerminalContextToastCopy(
              expiredTerminalContextCount,
              "empty",
              m,
            );
            toastManager.add(
              stackedThreadToast({
                type: "warning",
                title: toastCopy.title,
                description: toastCopy.description,
              }),
            );
          }
          return;
        }
        // SCIENT-FORK:START — shared agent-dispatch boundary: every send that reaches a model
        // offers setup and keeps its draft when the selected provider cannot answer yet.
        if (directPrompt === null && sendCtx.needsModelSetup) {
          const store = useComposerDraftStore.getState();
          if (directAnnotation) {
            store.addPreviewAnnotation(composerDraftTarget, directAnnotation.annotation);
            if (directAnnotation.image) {
              store.addImages(composerDraftTarget, [directAnnotation.image]);
            }
          }
          // This send was for the agent: annotation context only goes to it, and with people
          // in the room a plain send would have gone to them. The held draft stays the agent's.
          if (
            directAnnotation ||
            roomPostAppliesNow(scopeThreadRef(environmentId, activeThread.id))
          ) {
            store.setAgentOnly(composerDraftTarget, true);
          }
          composerRef.current?.showModelSetup?.();
          return;
        }
        // SCIENT-FORK:END
        if (!sendCtx.providerAvailable) {
          notifyDirectAnnotationAttached();
          return;
        }
        if (activeThread.projectId !== null && !activeProject) {
          toastManager.add(
            stackedThreadToast({
              type: "warning",
              title: m(msg("Choose a project first")),
              description: m(msg("This draft no longer points to an available project.")),
            }),
          );
          return;
        }
        const threadIdForSend = activeThread.id;
        const sendSnapshot = snapshotComposerSend({
          prompt: promptForSend,
          images: composerImages,
          files: effectiveComposerFiles,
          terminalContexts: effectiveComposerTerminalContexts,
          sendableTerminalContexts: sendableComposerTerminalContexts,
          previewAnnotations: composerPreviewAnnotations,
          reviewComments: effectiveReviewComments,
          threadContexts: composerThreadContexts,
          environmentContexts: composerEnvironmentContexts,
          replyTo,
          agentOnly:
            Boolean(directAnnotation) ||
            options?.targetAgent === true ||
            draftSnapshotForSend?.agentOnly === true,
        });
        const {
          files: composerFilesSnapshot,
          attachments: composerAttachmentsSnapshot,
          terminalContexts: composerTerminalContextsSnapshot,
          previewAnnotations: composerPreviewAnnotationsSnapshot,
          reviewComments: composerReviewCommentsSnapshot,
          threadContexts: composerThreadContextsSnapshot,
          environmentContexts: composerEnvironmentContextsSnapshot,
          messageText: messageTextForSend,
        } = sendSnapshot;
        const submissionTargetKey = composerTargetKey(
          scopeThreadRef(environmentId, threadIdForSend),
        );
        const selectedScientSkillNames = collectSelectedScientSkillNames(promptForSend);
        // Explicit actions (steer, annotations, direct prompts) keep their own admission payload.
        // A fresh session drops the old conversation, so it never compacts it first.
        const compactBeforeSend =
          freshArm === undefined &&
          shouldCompactBeforeSend({
            ordinaryServerSend:
              isServerThread && !steerRequested && !directAnnotation && directPrompt === null,
            multipleModels: multipleModelSelections !== null,
            resumeCompactionTokens,
            keepFullHistory,
            messageText: messageTextForSend,
          });
        // A plain folder can take a local send once Git status confirms it is outside a repository.
        let projectIsGitRepo = knownIsGitRepo;
        // SCIENT-FORK:START — a draft without a project has no folder to check, so it keeps
        // counting as a repository until Git status loads.
        if (!activeProject && projectIsGitRepo === undefined) projectIsGitRepo = true;
        // SCIENT-FORK:END
        if (
          knownIsGitRepo === undefined &&
          readEnvironmentPresentation(environmentId)?.serverConfig?.environment.capabilities
            .worktreeLaunchWithoutBaseRef !== true &&
          sendEnvMode === "worktree" &&
          !activeThreadBranch &&
          !activeThread.worktreePath &&
          !activeProjectIsScratch &&
          activeProject
        ) {
          // Older environments require a base ref in every worktree launch.
          projectIsGitRepo = true;
          const status = await refreshLocalStatus({
            environmentId,
            input: { cwd: activeProject.workspaceRoot, omitResult: false },
          });
          assertCurrentDraft();
          if (status._tag === "Success" && !("omitted" in status.value) && !status.value.isRepo) {
            projectIsGitRepo = false;
          }
        }
        // SCIENT-FORK:START — the guard above admits a draft without a project.
        const plainProjectBaseBranch = activeProject
          ? readWorktreeBaseBranch(activeProject)
          : undefined;
        // SCIENT-FORK:END
        const { missingWorktreeBaseBranch, baseBranchForWorktree, turnDispatchMode } =
          planComposerTurn({
            messageText: messageTextForSend,
            sendQueuesBehindSetup,
            isServerThread,
            activeMessageCount,
            sendEnvMode,
            worktreePath: activeThread.worktreePath,
            activeThreadBranch,
            projectIsGitRepo,
            plainProjectBaseBranch,
            isScratchProject: activeProjectIsScratch,
            // Scient owns eligibility; the shared planner owns worktree and dispatch mechanics.
            resumeCompactionTokens: compactBeforeSend ? resumeCompactionTokens : null,
            keepFullHistory,
            phase,
            dispatchMode,
            freshContext: freshArm !== undefined,
          });
        if (missingWorktreeBaseBranch) {
          setThreadError(
            threadIdForSend,
            m(msg("Select a base branch before sending in New worktree mode.")),
          );
          return;
        }
        const prepareWorktree = baseBranchForWorktree !== null;
        // A project may set its worktrees up with its own commands, which run only once a person
        // has approved their text. Asking takes as long as the user does, so the draft is compared
        // across it like any other wait before a send.
        // SCIENT-FORK:START — the send holds sendInFlightRef; a projectless draft has no layout.
        if (activeProject && (prepareWorktree || multipleModelSelections !== null)) {
          // The commands are read as they are now, which takes a round trip, so the send shows as sending.
          const showsWait = isCurrentRouteThread();
          if (showsWait) {
            beginLocalDispatch({
              preparingWorktree: true,
              submissionIntent:
                submissionIntent === "background" && !isLocalDraftThread
                  ? "foreground"
                  : submissionIntent,
            });
          }
          const layoutApproval = await ensureWorktreeLayoutApproved({
            environmentId,
            projectId: activeProject.id,
            projectTitle: activeProject.title,
          }).finally(() => {
            if (showsWait && isCurrentRouteThread()) resetLocalDispatch();
          });
          if (layoutApproval.status === "cancelled") return;
          if (layoutApproval.status === "blocked") {
            setThreadError(threadIdForSend, layoutApproval.message);
            return;
          }
          assertCurrentDraft();
        }
        // SCIENT-FORK:END

        // Records bind attachments by the id each side knows: the local id for the optimistic
        // row, the upload id (or local id on the data-URL path) on the wire; the server
        // rebinds them to the persisted id.
        const buildOutgoingMessageContext = (attachmentIds: ReadonlyArray<string>) =>
          buildMessageContext({
            terminalContexts: composerTerminalContextsSnapshot,
            reviewComments: composerReviewCommentsSnapshot,
            previewAnnotations: composerPreviewAnnotationsSnapshot,
            threadContexts: composerThreadContextsSnapshot,
            environmentContexts: composerEnvironmentContextsSnapshot,
            replyTo,
            attachments: composerAttachmentsSnapshot.map((attachment, index) => ({
              attachment,
              attachmentId: attachmentIds[index] ?? attachment.id,
            })),
          });
        const outgoingMessageContext = buildOutgoingMessageContext(
          composerAttachmentsSnapshot.map((attachment) => attachment.id),
        );
        const outgoingMessageText = formatOutgoingPrompt({
          provider: ctxSelectedProvider,
          model: ctxSelectedModel,
          models: ctxSelectedProviderModels,
          effort: ctxSelectedPromptEffort,
          text: messageTextForSend || ATTACHMENT_ONLY_BOOTSTRAP_PROMPT,
        });
        if (
          isCurrentRouteThread() &&
          composerRef.current?.validateProviderInput(outgoingMessageText) === false
        ) {
          return;
        }

        const readLiveAttachmentCapabilities = () =>
          liveAttachmentCapabilities(environmentId, composerFilesSnapshot, m);

        const multipleTargets: Array<{
          readonly selection: ModelSelection;
          readonly text: string;
          readonly interactionMode: ProviderInteractionMode;
        }> = [];
        for (const selection of multipleModelSelections ?? []) {
          const provider = providerInstanceEntries.find(
            (entry) => entry.instanceId === selection.instanceId,
          );
          if (!provider?.enabled || !provider.isAvailable || provider.status !== "ready") {
            setThreadError(
              threadIdForSend,
              m(msg`Provider for ${{ model: selection.model }} is unavailable.`),
            );
            return;
          }
          const providerBlockReason = getAntigravitySendBlockReason(
            provider.snapshot,
            selection.model,
            m,
          );
          if (providerBlockReason) {
            setThreadError(threadIdForSend, providerBlockReason);
            return;
          }
          const providerState = getComposerProviderState({
            provider: provider.driverKind,
            model: selection.model,
            models: provider.models,
            modelOptions: selection.options,
            promptInjectionState: getComposerPromptInjectionState(messageTextForSend),
          });
          const text = formatOutgoingPrompt({
            provider: provider.driverKind,
            model: selection.model,
            models: provider.models,
            effort: providerState.promptEffort,
            text: messageTextForSend || ATTACHMENT_ONLY_BOOTSTRAP_PROMPT,
          });
          if (isCurrentRouteThread() && composerRef.current?.validateProviderInput(text) === false)
            return;
          multipleTargets.push({
            selection: createModelSelection(
              selection.instanceId,
              selection.model,
              providerState.modelOptionsForDispatch,
            ),
            text,
            interactionMode: DEFAULT_INTERACTION_MODE,
          });
        }

        // Feedback declines the shown request for good, so it runs only after local commands and
        // every rejection above have accepted the send.
        if (approvalFeedbackTarget !== undefined) {
          if (
            composerImages.length > 0 ||
            effectiveComposerFiles.length > 0 ||
            effectiveComposerTerminalContexts.length > 0 ||
            composerPreviewAnnotations.length > 0 ||
            effectiveReviewComments.length > 0 ||
            composerThreadContexts.length > 0
          ) {
            setThreadError(
              activeThread.id,
              m(msg("Send approval feedback without attachments or added context.")),
            );
            return;
          }
          const currentApproval = pendingApprovalsRef.current.find(
            (approval) => approval.requestId === approvalFeedbackTarget.requestId,
          );
          if (
            !isCurrentDraft() ||
            promptRef.current !== promptForSend ||
            composerRef.current?.hasPendingAttachments() ||
            composerRef.current?.getSendContext().shownPendingApprovalIds[0] !==
              approvalFeedbackTarget.requestId ||
            currentApproval?.responseCapability !== "live" ||
            !currentApproval.supportsFeedback ||
            respondingRequestIdsRef.current.includes(approvalFeedbackTarget.requestId)
          )
            return;
          const feedbackDraftAtReply = useComposerDraftStore
            .getState()
            .getComposerDraft(composerDraftTarget);
          const feedbackResult = await settlePromise(() =>
            sendApprovalFeedback(currentApproval, trimmed, onRespondToApprovalStable),
          );
          if (
            feedbackResult._tag === "Success" &&
            feedbackResult.value &&
            isCurrentDraft() &&
            useComposerDraftStore.getState().getComposerDraft(composerDraftTarget) ===
              feedbackDraftAtReply &&
            promptRef.current === promptForSend &&
            !composerRef.current?.hasPendingAttachments()
          ) {
            promptRef.current = "";
            clearComposerDraftContent(composerDraftTarget, { sent: true }); // SCIENT-FORK: approval feedback.
            composerRef.current?.resetCursorState();
          }
          return;
        }
        const sendGeneration = ++composerSendGenerationRef.current;
        let submittedMessageId: MessageId | null = null;
        let requestAccepted = false;
        const unadmittedDraft: {
          recover?: (automatic?: boolean) => boolean;
          restore: ((interrupted: boolean) => void) | null;
        } = {
          restore: null,
        };
        let markMessageSent!: () => void;
        const messageSent = new Promise<void>((resolve) => {
          markMessageSent = resolve;
        });
        // SCIENT-FORK:START — the attempt runs as one settled unit: anything thrown fails it, and the
        // release below still runs, like the finally it replaces.
        const sendAttempt = await settlePromise(async () => {
          assertCurrentDraft();
          // SCIENT-FORK:END
          const attachmentCapabilitiesBeforeUpload = readLiveAttachmentCapabilities();
          if (attachmentCapabilitiesBeforeUpload.fileBlockReason !== null) {
            setThreadError(threadIdForSend, attachmentCapabilitiesBeforeUpload.fileBlockReason);
            return;
          }
          const turnUsesAttachmentUploads =
            composerFilesSnapshot.length > 0
              ? attachmentCapabilitiesBeforeUpload.supportsAttachmentUploads
              : readLiveAttachmentCapabilities().supportsAttachmentUploads;
          // Uploads finish after the message shows as sending; the turn starts once they land.
          if (turnUsesAttachmentUploads) startDraftAttachmentUploads(composerAttachmentsSnapshot);

          // SCIENT-FORK:START — a multiple-model send from a draft is a background submission.
          const resolvedSubmissionIntent =
            (multipleModelSelections !== null || submissionIntent === "background") &&
            isLocalDraftThread
              ? "background"
              : "foreground";
          // SCIENT-FORK:END
          if (
            isCurrentRouteThread() &&
            shouldDockDraftHeroForSubmission({
              isDraftHeroState,
              activeThreadKey,
              submissionIntent: resolvedSubmissionIntent,
            }) &&
            activeThreadKey
          ) {
            const docking = runMobileComposerTransition(
              () => {
                captureDraftHeroComposerRect();
                setDockedDraftHeroThreadKey(activeThreadKey);
              },
              {
                active: panelAnimationsActive,
                durationMs: panelAnimationDurationMs,
              },
            );
            // Awaiting only a real transition keeps an inline dock in the same render as the send.
            if (docking) await docking;
          }

          assertCurrentDraft();
          const attachmentCapabilitiesBeforeDispatch = readLiveAttachmentCapabilities();
          if (
            !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope) ||
            attachmentCapabilitiesBeforeDispatch.fileBlockReason !== null
          ) {
            setThreadError(
              threadIdForSend,
              attachmentCapabilitiesBeforeDispatch.fileBlockReason ??
                m(msg("This connection cannot change threads.")),
            );
            setDockedDraftHeroThreadKey((currentThreadKey) =>
              currentThreadKey === activeThreadKey ? null : currentThreadKey,
            );
            return;
          }
          // Declining is irreversible, so a redirect waits for its uploads instead of failing after.
          if (
            turnUsesAttachmentUploads &&
            composerAttachmentsSnapshot.length > 0 &&
            (sendCtx?.shownPendingApprovalIds.length ?? 0) > 0
          ) {
            await refreshExpiredAttachmentUploads({
              environmentId,
              images: composerAttachmentsSnapshot,
              draftTarget: composerDraftTarget,
            });
            assertCurrentDraft();
            const uploadBlockReason =
              readLiveAttachmentCapabilities().fileBlockReason ??
              (getUploadedAttachments({ environmentId, images: composerAttachmentsSnapshot }) ===
              null
                ? m(msg("Retry or remove failed uploads before sending."))
                : null);
            if (uploadBlockReason !== null) {
              setThreadError(threadIdForSend, uploadBlockReason);
              setDockedDraftHeroThreadKey((currentThreadKey) =>
                currentThreadKey === activeThreadKey ? null : currentThreadKey,
              );
              return;
            }
          }
          if (
            !(await declineApprovalsForSend({
              sendCtx,
              pendingApprovalIdsAtSend,
              promptAtSend,
              promptForSend,
              annotationImageId: directAnnotation?.image?.id,
              replyTo,
            }))
          )
            return;

          if (sendQueuesBehindSetup) {
            setSetupQueueSendThreadKey(activeThreadKey);
          } else if (isCurrentRouteThread()) {
            beginLocalDispatch({
              providerInstanceId: ctxSelectedModelSelection.instanceId,
              preparingWorktree: multipleModelSelections !== null || prepareWorktree,
              submissionIntent: resolvedSubmissionIntent,
            });
            beginWorktreeSetup(
              multipleModelSelections === null && prepareWorktree
                ? { environmentId, threadId: threadIdForSend }
                : null,
            );
          }

          // SCIENT-FORK:START — an ordinary send has a durable queue submission identity, so an
          // ambiguous response cannot submit twice.
          const delivery =
            originalSubmission?.delivery ??
            (steerRequested || directAnnotation ? "steer" : turnDispatchMode);
          let uploadedFileFingerprint: string | undefined;
          const submissionIdentityResult = await settlePromise(async () => {
            if (multipleModelSelections !== null) return undefined;
            const payload = {
              threadId: threadIdForSend,
              text: outgoingMessageText,
              context: outgoingMessageContext,
              modelSelection: ctxSelectedModelSelection,
              runtimeMode,
              interactionMode: DEFAULT_INTERACTION_MODE,
              selectedScientSkillNames,
              // Queue and auto can alternate as the thread becomes idle. Preserve their existing
              // journal key. An explicit change of intent must not consume a different operation.
              ...(delivery === "steer" || delivery === "restart" ? { delivery } : {}),
              ...(freshArm === undefined ? {} : { freshContext: true }),
              attachments: await Promise.all(
                composerAttachmentsSnapshot.map(async (attachment) => ({
                  type: attachment.type,
                  id: attachment.id,
                  name: attachment.name,
                  mimeType: attachment.mimeType,
                  data: attachment.file ? await readFileAsDataUrl(attachment.file) : attachment,
                  source: attachment.source,
                })),
              ),
            };
            if (composerFilesSnapshot.length > 0) {
              // Persisted files keep their local ID and metadata but lose their bytes.
              // The upload queue verifies the host copy before dispatch.
              uploadedFileFingerprint = await payloadFingerprint({
                ...payload,
                attachments: payload.attachments.map((attachment, index) =>
                  attachment.type === "file"
                    ? { ...attachment, data: composerAttachmentsSnapshot[index]!.sizeBytes }
                    : attachment,
                ),
              });
            }
            const persistedUploads = composerFilesSnapshot.flatMap((file) =>
              file.file === null &&
              file.uploadEnvironmentId === environmentId &&
              file.uploadedAttachmentId
                ? [file.uploadedAttachmentId]
                : [],
            );
            return queueSubmissionId(
              submissionTargetKey,
              payload,
              originalSubmission?.messageId,
              (id) =>
                !!readStreamedAdmission(
                  scopeThreadRef(environmentId, threadIdForSend),
                  MessageId.make(id),
                ),
              uploadedFileFingerprint && persistedUploads.length === composerFilesSnapshot.length
                ? uploadSubmissionKey(uploadedFileFingerprint, persistedUploads)
                : undefined,
            );
          });
          if (submissionIdentityResult._tag === "Failure") {
            if (!sendQueuesBehindSetup) resetLocalDispatch();
            setThreadError(
              threadIdForSend,
              chatActionErrorMessage(squashAtomCommandFailure(submissionIdentityResult), m),
            );
            return;
          }
          const submissionId = submissionIdentityResult.value;
          assertCurrentDraft();
          const messageIdForSend = submissionId ? MessageId.make(submissionId) : newMessageId();
          submittedMessageId = messageIdForSend;
          // SCIENT-FORK:END
          const messageCreatedAt = new Date().toISOString();
          const turnAttachmentsPromise = prepareTurnAttachments({
            environmentId,
            attachments: composerAttachmentsSnapshot,
            usesAttachmentUploads: turnUsesAttachmentUploads,
            draftTarget: composerDraftTarget,
          });
          if (multipleModelSelections !== null && activeProject) {
            await sendToMultipleModels({
              threadId: threadIdForSend,
              project: activeProject,
              branch: activeThreadBranch!,
              selections: multipleModelSelections,
              targets: multipleTargets,
              sendSnapshot,
              createdAt: messageCreatedAt,
              attachmentsPromise: turnAttachmentsPromise,
              usesAttachmentUploads: turnUsesAttachmentUploads,
              readFileBlockReason: () => readLiveAttachmentCapabilities().fileBlockReason,
              buildOutgoingMessageContext,
              selectedScientSkillNames,
              runtimeMode,
              isCurrentDraft: isCurrentDraft,
              isCurrentSend: () => composerSendGenerationRef.current === sendGeneration,
            });
            return;
          }
          const optimisticAttachments = optimisticMessageAttachments(composerAttachmentsSnapshot);
          // SCIENT-FORK:START — a send the server will queue previews in the queue strip and is
          // framed only once it starts; a send that starts now is framed immediately.
          const previewQueueAdmission =
            compactBeforeSend ||
            sendQueuesBehindSetup ||
            shouldPreviewQueueAdmission({
              ordinaryServerSend: isServerThread && !steerRequested && !directAnnotation,
              phase,
              hasWaitingItems:
                serverProjection?.runs.some((run) => run.status === "queued") === true,
              awaitingCompletion: hasHeldQueuedRuns,
            });
          if (!previewQueueAdmission && isCurrentRouteThread())
            frameSubmittedMessage(messageIdForSend, readingPositionAtSend);
          // SCIENT-FORK:END
          const optimisticMessage: ChatMessage = {
            id: messageIdForSend,
            role: "user",
            text: outgoingMessageText,
            ...(optimisticAttachments.length > 0 ? { attachments: optimisticAttachments } : {}),
            ...(outgoingMessageContext !== undefined ? { context: outgoingMessageContext } : {}),
            runId: null,
            createdAt: messageCreatedAt,
            updatedAt: messageCreatedAt,
            streaming: false,
            ...(previewQueueAdmission
              ? { queueAdmission: { threadKey: routeThreadKey, accepted: false } }
              : {}),
          };
          setOptimisticUserMessages((existing) => [...existing, optimisticMessage]);
          setThreadError(threadIdForSend, null);
          // SCIENT-FORK:START — the draft clears as the message shows, like upstream.
          let recoveryIdentity = originalSubmission;
          if (directPrompt === null) {
            optimisticBlobPreviews.track(optimisticMessage);
            const wasFollowUpDraft = isFollowUpDraft(composerDraftTarget);
            options?.admission?.("cleared");
            clearComposerDraftContent(composerDraftTarget, {
              sent: true,
              keepSavedUntil: messageSent,
            });
            writeToEditor("");
            draftClearedForSend = true;
            const putDraftBack = () => {
              if (
                recoveryIdentity &&
                readStreamedAdmission(
                  scopeThreadRef(environmentId, threadIdForSend),
                  recoveryIdentity.messageId,
                )
              )
                return;
              restoreComposerDraft(composerDraftTarget, sendSnapshot);
              if (recoveryIdentity) markUnconfirmedDraft(composerDraftTarget, recoveryIdentity);
              if (wasFollowUpDraft) markFollowUpDraft(composerDraftTarget);
              const cursor = collapseExpandedComposerCursor(
                messageTextForSend,
                messageTextForSend.length,
              );
              writeToEditor(messageTextForSend, { cursor, detectTrigger: true });
              options?.admission?.("restored");
            };
            unadmittedDraft.recover = (automatic = false) => {
              if (
                (!automatic && sendInFlightRef.current) ||
                (composerRef.current?.getAttachmentTargetKey() ===
                  composerTargetKey(composerDraftTarget) &&
                  (promptRef.current !== "" || composerRef.current.hasPendingAttachments())) ||
                !canRestoreFailedComposerDraft(composerDraftTarget)
              )
                return false;
              putDraftBack();
              return true;
            };
            unadmittedDraft.restore = (interrupted) => {
              // A restored draft clones its images, so the sent copies are no longer used.
              optimisticBlobPreviews.release(optimisticMessage);
              if (canRestoreFailedComposerDraft(composerDraftTarget)) {
                putDraftBack();
                return;
              }
              // The toast holds the only copy of the failed message, so it stays until dismissed.
              const recoveryToastId = toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title:
                    interrupted || recoveryIdentity
                      ? m(msg("Message may not have been sent"))
                      : m(msg("Message not sent")),
                  description: m(
                    msg(
                      "Your new draft was kept. Restore the failed message to that conversation once the draft is sent or cleared.",
                    ),
                  ),
                  timeout: 0,
                  actionProps: {
                    children: m(msg("Restore message")),
                    // Reads only state that outlives this composer, so it still works after a remount.
                    onClick: () => {
                      if (!unadmittedDraft.recover?.()) {
                        toastManager.update(recoveryToastId, {
                          description: m(
                            msg("Send, stash or clear that conversation's current draft first."),
                          ),
                        });
                        return;
                      }
                      toastManager.close(recoveryToastId);
                    },
                  },
                }),
              );
            };
          }
          // SCIENT-FORK:END
          if (expiredTerminalContextCount > 0) {
            const toastCopy = buildExpiredTerminalContextToastCopy(
              expiredTerminalContextCount,
              "omitted",
              m,
            );
            toastManager.add(
              stackedThreadToast({
                type: "warning",
                title: toastCopy.title,
                description: toastCopy.description,
              }),
            );
          }

          // SCIENT-FORK:START — the title reads plain text: no inline references or citation marks.
          const title = deriveComposerSendTitle(
            {
              ...sendSnapshot,
              messageText: composerCitationsToPlainText(stripInlineContextReferences(trimmed)),
            },
            m,
          );
          // SCIENT-FORK:END
          const threadCreateModelSelection = createModelSelection(
            ctxSelectedModelSelection.instanceId,
            ctxSelectedModel || activeProjectDefaultModelSelection?.model || DEFAULT_MODEL,
            ctxSelectedModelSelection.options,
          );

          let failure: AtomCommandResult<unknown, unknown> | null = null;
          // SCIENT-FORK:START — steer retains its explicit settings path. Ordinary settings are
          // committed by the server only when the submitted payload is admitted to start.
          if (
            (steerRequested || directAnnotation) &&
            !sendQueuesBehindSetup &&
            activeMessageCount === 0 &&
            isServerThread
          ) {
            assertCurrentDraft();
            const titleResult = await updateThreadMetadata({
              environmentId,
              input: {
                threadId: threadIdForSend,
                title,
              },
            });
            if (titleResult._tag === "Failure") {
              failure = titleResult;
            }
          }

          if (failure === null && isServerThread && (steerRequested || directAnnotation)) {
            assertCurrentDraft();
            const settingsResult = await persistThreadSettingsForNextTurn({
              assertCurrent: assertCurrentDraft,
              threadId: threadIdForSend,
              createdAt: messageCreatedAt,
              ...(ctxSelectedModel ? { modelSelection: ctxSelectedModelSelection } : {}),
              ...(localCheckoutBranchMismatch
                ? { branch: localCheckoutBranchMismatch.currentBranch }
                : {}),
              runtimeMode,
              interactionMode: DEFAULT_INTERACTION_MODE,
            });
            if (settingsResult._tag === "Failure") {
              failure = settingsResult;
            }
          }
          if (
            failure === null &&
            isServerThread &&
            !steerRequested &&
            !directAnnotation &&
            localCheckoutBranchMismatch
          ) {
            assertCurrentDraft();
            const branchResult = await updateThreadMetadata({
              environmentId,
              input: {
                threadId: threadIdForSend,
                branch: localCheckoutBranchMismatch.currentBranch,
              },
            });
            if (branchResult._tag === "Failure") failure = branchResult;
          }
          // SCIENT-FORK:END

          const turnAttachmentsResult = await settlePromise(async () => {
            const turnAttachments = await turnAttachmentsPromise;
            const liveFileBlockReason = readLiveAttachmentCapabilities().fileBlockReason;
            if (liveFileBlockReason !== null) {
              throw new Error(liveFileBlockReason);
            }
            return turnAttachments;
          });
          if (failure === null && turnAttachmentsResult._tag === "Failure") {
            failure = turnAttachmentsResult;
          }

          // Snapshot the next thread now; starting a turn can move this thread in the list.
          const advanceToNextThread =
            submissionIntent === "next" && !isLocalDraftThread
              ? (planAdvanceToNextThread(scopeThreadRef(environmentId, threadIdForSend)) ??
                handleNewThreadInActiveProject)
              : null;
          if (failure === null && compactBeforeSend) {
            assertCurrentDraft();
            const compactResult = await startThreadTurn({
              environmentId,
              input: {
                commandId: CommandId.make(
                  submissionId ? `composer-compaction:${submissionId}` : randomUUID(),
                ),
                threadId: threadIdForSend,
                message: {
                  messageId: newMessageId(),
                  role: "user",
                  text: "/compact",
                  attachments: [],
                  idleCompaction: "onReturn",
                },
                modelSelection: ctxSelectedModelSelection,
                runtimeMode,
                interactionMode: DEFAULT_INTERACTION_MODE,
                waitForSession: true,
              },
            });
            if (compactResult._tag === "Failure") failure = compactResult;
          }

          let turnStartSucceeded = false;
          let unconfirmed = false;
          let backgroundDraftOpened = false;
          if (failure === null && turnAttachmentsResult._tag === "Success") {
            const sendGroup = draftSendGroup(draftThread?.group, environmentId);
            // SCIENT-FORK:START — a draft without a project starts no project thread.
            const shouldCreateThread = isLocalDraftThread && activeThread.projectId !== null;
            // SCIENT-FORK:END
            const bootstrap =
              shouldCreateThread || prepareWorktree
                ? {
                    ...(shouldCreateThread
                      ? {
                          createThread: {
                            projectId: activeThread.projectId,
                            title,
                            modelSelection: threadCreateModelSelection,
                            runtimeMode,
                            interactionMode: DEFAULT_INTERACTION_MODE,
                            branch: activeThreadBranch,
                            worktreePath: activeThread.worktreePath,
                            createdAt: activeThread.createdAt,
                            ...(sendGroup ? { group: sendGroup } : {}),
                          },
                        }
                      : !isLocalDraftThread && activeProject
                        ? {
                            existingThread: {
                              projectId: activeProject.id,
                              title: activeThread.title,
                            },
                          }
                        : {}),
                    ...(prepareWorktree && activeProject
                      ? {
                          prepareWorktree: {
                            projectCwd: activeProject.workspaceRoot,
                            ...(baseBranchForWorktree === undefined
                              ? plainProjectBaseBranch && { plainProjectBaseBranch }
                              : { baseBranch: baseBranchForWorktree }),
                            // SCIENT-FORK:START
                            branch: buildTemporaryWorktreeBranchName(randomHex),
                            // SCIENT-FORK:END
                            ...(startFromOrigin ? { startFromOrigin: true } : {}),
                            ...(worktreeRepositories ? { repositories: worktreeRepositories } : {}),
                          },
                          runSetupScript: true,
                        }
                      : {}),
                  }
                : undefined;
            const backgroundThreadRef =
              resolvedSubmissionIntent === "background"
                ? scopeThreadRef(activeThread.environmentId, threadIdForSend)
                : null;
            if (backgroundThreadRef) {
              beginBackgroundDraftSubmissionByRef(backgroundThreadRef);
            }
            // SCIENT-FORK:START — the turn packet carries the submission's durable command id and
            // the selected Scient skills.
            const commandIdForSend = CommandId.make(
              submissionId ? `composer-submission:${submissionId}` : randomUUID(),
            );
            let dispatched = false;
            const preparedPacket: Parameters<typeof startThreadTurn>[0] = {
              environmentId,
              input: {
                commandId: commandIdForSend,
                threadId: threadIdForSend,
                selectedScientSkillNames,
                message: {
                  messageId: messageIdForSend,
                  role: "user",
                  attachments: turnAttachmentsResult.value,
                  ...withMessageContext({
                    text: outgoingMessageText,
                    context: buildOutgoingMessageContext(
                      boundAttachmentIds(turnAttachmentsResult.value, composerAttachmentsSnapshot),
                    ),
                  }),
                },
                modelSelection: ctxSelectedModelSelection,
                titleSeed: title,
                runtimeMode,
                interactionMode: DEFAULT_INTERACTION_MODE,
                dispatchMode: delivery,
                ...(freshArm === undefined ? {} : { freshContext: true }),
                ...(bootstrap ? { bootstrap } : {}),
                createdAt: messageCreatedAt,
                waitForSession: true,
                onSent: () => {
                  dispatched = true;
                  markMessageSent();
                },
              },
            };
            assertCurrentDraft();
            // Read the live session, not the render snapshot: the draft is finalized away once
            // the thread exists.
            const checkoutPullRequestUrl = isLocalDraftThread
              ? checkoutPullRequestUrlToLink(
                  draftId === null
                    ? null
                    : useComposerDraftStore.getState().getDraftSession(draftId),
                )
              : null;
            // SCIENT-FORK:END
            const finishProjectCheck =
              baseBranchForWorktree === undefined &&
              !sendQueuesBehindSetup &&
              isCurrentRouteThread()
                ? beginWorktreeSetup({ environmentId, threadId: threadIdForSend }, true)
                : undefined;
            // SCIENT-FORK:START
            options?.admission?.("attempted");
            const acknowledge = isCurrentRouteThread()
              ? sent(environmentId, routeThreadKey, messageIdForSend)
              : undefined;
            const launch = startThreadTurn(preparedPacket);
            // SCIENT-FORK:END
            const startPromise = finishProjectCheck ? launch.finally(finishProjectCheck) : launch;
            if (backgroundThreadRef) {
              markPromotedDraftThreadByRef(backgroundThreadRef);
              const backgroundProjectRef = activeProjectRef;
              if (backgroundProjectRef) {
                const backgroundWorkspaceOptions = resolveBackgroundDraftWorkspaceOptions({
                  envMode: sendEnvMode,
                  branch: activeThreadBranch,
                  startFromOrigin,
                });
                try {
                  backgroundDraftOpened = Boolean(
                    await handleNewThread(backgroundProjectRef, backgroundWorkspaceOptions),
                  );
                } catch (error) {
                  clearBackgroundDraftSubmissionByRef(backgroundThreadRef);
                  toastManager.add(
                    stackedThreadToast({
                      type: "warning",
                      title: m(msg("Could not open a fresh composer")),
                      description: thrownErrorMessage(error, m) ?? undefined,
                    }),
                  );
                }
              }
            }
            const startResult = await startPromise;
            // SCIENT-FORK:START — only restore a failed send if the server hasn't shown it.
            const ref = scopeThreadRef(environmentId, threadIdForSend);
            const streamed =
              startResult._tag === "Failure" ? readStreamedAdmission(ref, messageIdForSend) : null;
            if (startResult._tag === "Failure" && !streamed) {
              acknowledge?.("failed");
              const rejected = isRejectedSubmission(
                commandIdForSend,
                squashAtomCommandFailure(startResult),
              );
              options?.admission?.(rejected ? "rejected" : "unconfirmed");
              unconfirmed =
                dispatched && !bootstrap && !rejected && isAtomCommandOutcomeUnknown(startResult);
              if (rejected) {
                recoveryIdentity = undefined;
                closeUnconfirmedSend(ref, messageIdForSend);
              }
              failure = startResult;
              // A durably rejected identity would refuse this draft forever; a new one can be
              // admitted once the user resolves the cause.
              if (submissionId) {
                try {
                  retireRejectedQueueSubmission(
                    submissionTargetKey,
                    submissionId,
                    commandIdForSend,
                    squashAtomCommandFailure(startResult),
                  );
                } catch {
                  // Unwritable storage keeps the identity, which only repeats the rejection.
                }
              }
              // SCIENT-FORK:END
            } else {
              closeUnconfirmedSend(ref, messageIdForSend);
              turnStartSucceeded = true;
              const skillRefresh = skillReloadRefresh({
                prompt: trimmed,
                environmentId,
                instanceId: ctxSelectedModelSelection.instanceId,
                cwd: activeThread.worktreePath ?? activeProject?.workspaceRoot,
              });
              if (skillRefresh) void refreshProviders(skillRefresh);
              if (checkoutPullRequestUrl) {
                linkCheckoutPullRequest(
                  scopeThreadRef(activeThread.environmentId, threadIdForSend),
                  checkoutPullRequestUrl,
                );
              }
              // Like the fresh-session arm, a toggle made during this send belongs to the next message.
              if (keepFullHistory) setKeepFullHistory(routeThreadKey, false);
              if (freshArm !== undefined) disarmFreshSession(routeThreadKey, freshArm);
              // SCIENT-FORK:START — an admitted send persists its cleared draft and releases its
              // submission identity.
              requestAccepted = true;
              const queued =
                startResult._tag === "Success"
                  ? "queued" in startResult.value && startResult.value.queued === true
                  : streamed?.queued === true;
              acknowledge?.(queued ? "queued" : "accepted");
              options?.admission?.(queued ? "queued" : "accepted");
              if (draftClearedForSend) flushComposerDraftPersistence();
              if (submissionId) {
                try {
                  acknowledgeQueueSubmission(submissionTargetKey, submissionId);
                } catch (cause) {
                  setThreadError(threadIdForSend, chatActionErrorMessage(cause, m));
                }
              }
              setOptimisticUserMessages((existing) =>
                settleQueueAdmissionPreview(existing, messageIdForSend, queued),
              );
              if (queued) {
                if (!sendQueuesBehindSetup) resetLocalDispatch();
              } else {
                if (previewQueueAdmission && currentRouteThreadKeyRef.current === routeThreadKey)
                  frameSubmittedMessage(messageIdForSend, readingPositionAtSend);
                clearUsageLimitsFor(routeThreadKey);
                acknowledgeActiveThreadWoke();
              }
              if (turnUsesAttachmentUploads) {
                releaseDraftAttachments(composerAttachmentsSnapshot);
              }
              // SCIENT-FORK:END
              // An earlier send of this draft can report itself not sent while this one prepares.
              if (isLocalDraftThread) toastManager.close(notSentToastId);
              if (backgroundThreadRef) {
                if (backgroundDraftOpened || currentRouteThreadKeyRef.current !== routeThreadKey) {
                  finalizePromotedDraftThreadByRef(backgroundThreadRef);
                } else {
                  clearBackgroundDraftSubmissionByRef(backgroundThreadRef);
                }
                if (backgroundDraftOpened) {
                  toastManager.add({
                    type: "success",
                    title: m(msg("Started in background")),
                    timeout: 5_000,
                    actionProps: {
                      children: m(msg({ context: "verb, opens the background thread" })`Open`),
                      onClick: () => {
                        void navigate({
                          to: "/$environmentId/$threadId",
                          params: buildThreadRouteParams(backgroundThreadRef),
                        });
                      },
                    },
                  });
                }
              } else if (currentRouteThreadKeyRef.current === routeThreadKey) {
                if (submissionIntent === "background") handleNewThreadInActiveProject();
                else advanceToNextThread?.();
              }
            }
          }

          // A message can wait while its server is removed, which cleared the drafts of its threads.
          const serverRemoved = readEnvironmentPresentation(environmentId) === undefined;
          if (failure !== null && !serverRemoved) {
            if (resolvedSubmissionIntent === "background" && draftId && draftThread) {
              restoreFailedDraftThread(
                draftId,
                draftThread,
                wasBootstrapThreadDeleted(squashAtomCommandFailure(failure)) ||
                  wasLaunchThreadIdTaken(squashAtomCommandFailure(failure))
                  ? newThreadId()
                  : threadIdForSend,
              );
              clearBackgroundDraftSubmissionByRef(scopeThreadRef(environmentId, threadIdForSend));
            }
            // SCIENT-FORK:START — a failed send leaves the timeline and returns its cleared draft
            // without overwriting typing during flight; a held draft was never cleared.
            setOptimisticUserMessages((existing) =>
              existing.filter((message) => message.id !== messageIdForSend),
            );
            // A disconnected retry says nothing about the first dispatch.
            if (unconfirmed || recoveryIdentity) {
              if (draftClearedForSend) optimisticBlobPreviews.release(optimisticMessage);
              recoveryIdentity = {
                target: submissionTargetKey,
                messageId: messageIdForSend,
                delivery,
              };
              if (
                unconfirmed &&
                uploadedFileFingerprint &&
                turnAttachmentsResult._tag === "Success"
              ) {
                const ids = turnAttachmentsResult.value.flatMap((attachment) =>
                  attachment.type === "file" ? [attachment.id] : [],
                );
                try {
                  rememberUploadedSubmission(
                    submissionTargetKey,
                    messageIdForSend,
                    uploadSubmissionKey(uploadedFileFingerprint, ids),
                  );
                } catch {
                  // Storage failure must not prevent recovery. A restored draft with
                  // no matching journal entry refuses to send under a fresh ID.
                }
              }
              const error = squashAtomCommandFailure(failure);
              showUnconfirmedSend({
                ref: scopeThreadRef(environmentId, threadIdForSend),
                messageId: messageIdForSend,
                m,
                recover: unadmittedDraft.recover,
                restored: unadmittedDraft.recover?.(true) ?? false,
                detail:
                  originalSubmission || isDispatchCommandError(error)
                    ? (thrownErrorMessage(error, m) ?? undefined)
                    : undefined,
                clearRestored: () => {
                  const composer = composerRef.current;
                  if (
                    composer?.getAttachmentTargetKey() === composerTargetKey(composerDraftTarget) &&
                    (promptRef.current !== messageTextForSend || composer.hasPendingAttachments())
                  )
                    return false;
                  clearComposerDraftContent(composerDraftTarget, { sent: true });
                  writeToEditor("");
                  flushComposerDraftPersistence();
                  return true;
                },
                accepted: (releaseAttachments) => {
                  if (freshArm !== undefined) disarmFreshSession(routeThreadKey, freshArm);
                  if (releaseAttachments && turnUsesAttachmentUploads)
                    releaseDraftAttachments(composerAttachmentsSnapshot);
                },
              });
            } else unadmittedDraft.restore?.(isAtomCommandInterrupted(failure));
            unadmittedDraft.restore = null;
            // SCIENT-FORK:END
            if (!recoveryIdentity && !isAtomCommandInterrupted(failure)) {
              const error = squashAtomCommandFailure(failure);
              if (
                resolvedSubmissionIntent !== "background" &&
                isLocalDraftThread &&
                draftId &&
                (wasBootstrapThreadDeleted(error) || wasLaunchThreadIdTaken(error))
              ) {
                const failedDraftSession = getDraftSession(draftId);
                if (failedDraftSession?.threadId === threadIdForSend) {
                  setLogicalProjectDraftThreadId(
                    failedDraftSession.logicalProjectKey,
                    {
                      environmentId: failedDraftSession.environmentId,
                      projectId: failedDraftSession.projectId,
                    },
                    draftId,
                    {
                      threadId: newThreadId(),
                      createdAt: new Date().toISOString(),
                    },
                  );
                }
              }
              setThreadError(
                threadIdForSend,
                thrownErrorMessage(error, m) ?? m(msg("Failed to send message.")),
              );
              if (backgroundDraftOpened && draftId) {
                toastManager.add(
                  stackedThreadToast({
                    type: "error",
                    title: m(msg("Background task failed")),
                    description: thrownErrorMessage(error, m) ?? m(msg("Failed to send message.")),
                    actionProps: {
                      children: m(msg("Open draft")),
                      onClick: () => {
                        void navigate({ to: "/draft/$draftId", params: { draftId } });
                      },
                    },
                  }),
                );
              }
            }
          }
          if (!turnStartSucceeded) {
            setDockedDraftHeroThreadKey((currentThreadKey) =>
              currentThreadKey === activeThreadKey ? null : currentThreadKey,
            );
            if (!sendQueuesBehindSetup && isCurrentRouteThread()) resetLocalDispatch();
          }
          if (
            turnStartSucceeded &&
            !steerRequested &&
            !directAnnotation &&
            submissionId &&
            !sendQueuesBehindSetup
          )
            resetLocalDispatch();
        });
        // SCIENT-FORK:START — a thrown attempt removes its unadmitted row and reports the cause.
        if (sendAttempt._tag === "Failure") {
          const failedMessageId = submittedMessageId;
          if (!requestAccepted && failedMessageId !== null) {
            setOptimisticUserMessages((existing) =>
              existing.filter((message) => message.id !== failedMessageId),
            );
            unadmittedDraft.restore?.(false);
          }
          setThreadError(
            threadIdForSend,
            chatActionErrorMessage(squashAtomCommandFailure(sendAttempt), m),
          );
          if (!sendQueuesBehindSetup) resetLocalDispatch();
        }
        markMessageSent();
        // Release only this settled attempt. Its durable identity handles an
        // ambiguous response; navigation does not manufacture another send.
        if (composerSendGenerationRef.current === sendGeneration) {
          setSetupQueueSendThreadKey((current) => (current === activeThreadKey ? null : current));
        }
        // SCIENT-FORK:END
      } catch (error) {
        if (currentRouteThreadKeyRef.current === routeThreadKey) {
          setThreadError(activeThread.id, chatActionErrorMessage(error, m));
        }
      }
    })().finally(() => {
      sendInFlightRef.current = false;
    });
  };
  const onSend = useStableCallback(sendFromRender);

  const onSendLatest = useStableCallback(onSend);
  // SCIENT-FORK:START — in a thread with people in it, a message is for them first.
  const postToRoom = useRoomComposerPost({
    environmentId,
    threadId: isServerThread && activeThread ? activeThread.id : null,
    composerDraftTarget,
    promptRef,
    onError: setThreadError,
  });
  // SCIENT-FORK:END
  // Auto balance can move a draft to another machine, and so to another key, while it stays open.
  const isStillOpen = () => currentRouteThreadKeyRef.current !== null;
  const reportDraftChangedBeforeSend = () => {
    const draft = draftId && useComposerDraftStore.getState().getDraftSession(draftId);
    // A second send can start the thread while the first one still waits.
    if (!draft || draft.promotedTo) return;
    if (!isStillOpen() || !activeThread) {
      toastManager.add({
        id: notSentToastId,
        ...stackedThreadToast({
          type: "warning",
          title: m(msg("Message not sent")),
          description: m(msg("Your new draft was kept.")),
          timeout: 0,
          actionProps: {
            children: m(msg("Open draft")),
            onClick: () => {
              void navigate({ to: "/draft/$draftId", params: { draftId } });
            },
          },
        }),
      });
      return;
    }
    setThreadError(
      activeThread.id,
      m(msg("Draft changed while preparing this message. Review it and send again.")),
    );
  };
  const waitBeforeSend = async <T>(pending: Promise<T>) => {
    const finishWatching = watchComposerSendEdits(composerDraftTarget);
    const fanoutSelectionsAtom = draftFanoutSelectionsAtom(routeThreadKey);
    const fanoutSelections = appAtomRegistry.get(fanoutSelectionsAtom);
    sendInFlightRef.current = true;
    const result = await pending
      .catch((error: unknown) => {
        finishWatching();
        return Promise.reject(error);
      })
      .finally(() => {
        sendInFlightRef.current = false;
      });
    const watchedStatus = finishWatching();
    const draftStatus =
      watchedStatus === "ready" &&
      !Equal.equals(fanoutSelections, appAtomRegistry.get(fanoutSelectionsAtom))
        ? "edited"
        : watchedStatus;
    const sameRoute = currentRouteThreadKeyRef.current === routeThreadKey;
    if (draftStatus === "edited") reportDraftChangedBeforeSend();
    return { result, draftReady: draftStatus === "ready", sameRoute };
  };
  const sendWithEnvironmentRefresh = async (...args: Parameters<typeof onSend>) => {
    const refresh =
      args[3] || sendInFlightRef.current || readPendingEnvironmentChange() !== null
        ? null
        : refreshBeforeSend(isGitRepo);
    if (refresh === null) return onSend(...args);
    const { result, draftReady } = await waitBeforeSend(refresh);
    if (!draftReady) return;
    if (result === "changed" || !isStillOpen()) return reportDraftChangedBeforeSend();
    if (result) return onSendLatest(...args);
  };
  const sendWithEnvironmentRefreshLatest = useStableCallback(sendWithEnvironmentRefresh);
  const onSendWithRouting = async (...args: Parameters<typeof onSend>) => {
    args[0]?.preventDefault();
    toastManager.close(notSentToastId);
    // SCIENT-FORK:START — only a plain new message is for people.
    const roomSendCtx = composerRef.current?.getSendContext();
    const roomAppliesNow = postToRoom.appliesNow();
    if (
      (postToRoom.appliesAtRender || roomAppliesNow) &&
      composerSendIsForPeople({
        steer: args[4]?.steer === true,
        alternate: isAlternateComposerSend({
          event: args[0],
          dispatchMode: args[1],
          submissionIntent: args[2],
        }),
        directPrompt: args[4]?.directPrompt !== undefined,
        annotation: args[3] !== undefined,
        queueEdit: queuedRunEdit.isEditing,
        answering:
          (Boolean(activePendingUserInput) && roomSendCtx?.answeringPendingUserInput !== false) ||
          (roomSendCtx?.shownPendingApprovalIds.length ?? 0) > 0,
        agentOnly:
          args[4]?.targetAgent === true ||
          !!useComposerDraftStore.getState().getComposerDraft(composerDraftTarget)?.unconfirmedSend,
        prompt: promptRef.current,
      })
    ) {
      if (postToRoom.appliesAtRender !== roomAppliesNow) return;
      // An image still compressing would be left out of the post, so it waits as a send to the
      // agent does; the people stay its destination.
      const held = holdComposerSend(composerDraftTarget);
      if (held === null) return postToRoom.post();
      if ((await held).status === "cancelled" || !postToRoom.appliesNow()) return;
      // Work claimed during the wait, such as a dropped thread's transcript, blocks the post.
      if (notifyIfDraftWorkPending(composerTargetKey(composerDraftTarget), m)) return;
      const draft = useComposerDraftStore.getState().getComposerDraft(composerDraftTarget);
      return postToRoom.post({ prompt: draft?.prompt ?? "" });
    }
    // SCIENT-FORK:END
    const workspaceDefault =
      draftId && !sendInFlightRef.current ? readPendingWorkspaceDefault(draftId) : null;
    if (workspaceDefault === null) return sendWithEnvironmentRefresh(...args);
    const { result, draftReady, sameRoute } = await waitBeforeSend(workspaceDefault);
    if (result === "moved") reportDraftChangedBeforeSend();
    if (result === false || result === "moved" || !draftReady) return;
    if (!sameRoute) return reportDraftChangedBeforeSend();
    return sendWithEnvironmentRefreshLatest(...args);
  };
  // SCIENT-FORK:START — setup, room posts and fan-out aren't single turn acknowledgements.
  const withReceipt = (...args: Parameters<typeof onSend>) => {
    const receipt = args[4]?.admission;
    const result = onSendWithRouting(...args);
    return receipt ? result.finally(() => receipt("settled")) : result;
  };
  return { onSend: withReceipt };
  // SCIENT-FORK:END
}
