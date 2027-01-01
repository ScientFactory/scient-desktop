import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import {
  EnvironmentId,
  MessageId,
  ProjectId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { OrchestrationV2DispatchCommandError } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { scopeThreadShell } from "@t3tools/client-runtime/state/shell";
import { settlePromise, type AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import { useNavigate } from "@tanstack/react-router";
import * as DateTime from "effect/DateTime";
import { useLayoutEffect } from "react";
import { act, render } from "../../../test/render";
import { describe, expect, it, vi } from "vite-plus/test";
import type { StartThreadTurnInput } from "@t3tools/client-runtime/operations";
import {
  useComposerDraftStore,
  composerTargetKey,
  markUnconfirmedDraft,
} from "../../composerDraftStore";
import * as session from "../../state/session";
import * as submission from "../../scient/threadQueue/submission";
import type { ChatComposerHandle } from "./ChatComposer";
import { draftSendState } from "./chatViewSend";
import { useComposerSend, type ComposerSendInput } from "./useComposerSend";
import { useComposerResume } from "./useComposerResume";
import { useComposerAttachmentIntake } from "./useComposerAttachmentIntake";
import {
  countPreparingComposerImages,
  removePreparingComposerImages,
  usePreparingComposerImages,
} from "./preparingComposerImages";
import * as imageCompression from "../../lib/imageCompression";
import * as attachmentUploads from "../../lib/attachmentUploadQueue";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentServerConfigsAtom } from "../../state/server";
import { pendingDraftWork } from "./pendingDraftWork";
import * as roomComposer from "../../scient/room/roomComposer";
import { useMultipleModelSend } from "./useMultipleModelSend";
import type { useQueuedRunEdit } from "./useQueuedRunEdit";
import { toastManager } from "../ui/toast";
// SCIENT-FORK: `/feedback` opens Send feedback to Scient.
import { useFeedbackDraft } from "../../scient/feedback/feedbackStore";
import { formatInlineContextReference } from "@t3tools/client-runtime/composer-editor/inline-context-references";
import { responseContextRecord, threadContextReference } from "../../lib/composerContextRecords";
import { threadContextRecord } from "@t3tools/shared/composerContextReferences";

const bindings = vi.hoisted(() => ({
  command: vi.fn<
    (packet: {
      readonly environmentId: EnvironmentId;
      readonly input: StartThreadTurnInput;
    }) => Promise<AtomCommandResult<{ queued: boolean }, unknown>>
  >(async () => AsyncResult.success({ queued: false })),
}));
vi.mock("../../state/use-orchestration-command", () => ({
  useOrchestrationCommand: () => bindings.command,
}));
vi.mock("../../hooks/useSettings", () => ({
  useClientSettingsHydrated: () => true,
  useEnvironmentSettings: () => false,
}));
vi.mock("../../hooks/useHandleNewThread", () => ({
  useNewThreadHandler: () => async () => {},
  readPendingWorkspaceDefault: () => null,
}));
vi.mock("@tanstack/react-router", { spy: true });
vi.mock("../../state/session", { spy: true });
vi.mock("../../scient/threadQueue/submission", { spy: true });
vi.mock("../../lib/imageCompression", { spy: true });
vi.mock("../../lib/attachmentUploadQueue", { spy: true });
vi.mock("../../scient/room/roomComposer", { spy: true });
vi.mock("../ChatView.logic", { spy: true });
// Every server here is still saved, so a failed send returns its draft; a removed one does not.
vi.mock("../../state/presentation", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../state/presentation")>();
  const { Atom } = await import("effect/reactivity");
  const presentations = actual.environmentPresentations.presentationsAtom;
  const saved = { entry: { target: {} } };
  class SavedEnvironments extends Map<unknown, unknown> {
    override get(environmentId: unknown) {
      return super.get(environmentId) ?? saved;
    }
  }
  return {
    ...actual,
    environmentPresentations: {
      ...actual.environmentPresentations,
      presentationsAtom: Atom.make((get) => new SavedEnvironments(get(presentations))) as never,
    },
  };
});

/** Holds the send at its submission identity, its first yield before dispatch. */
function heldSubmissionIdentity() {
  const result = Promise.withResolvers<string>();
  const identify = vi.mocked(submission.queueSubmissionId);
  identify.mockImplementationOnce(() => result.promise);
  return {
    ...result,
    identify,
    [Symbol.dispose]: () => identify.mockReset(),
  };
}

function queuedRunEditStub(
  overrides: Partial<ReturnType<typeof useQueuedRunEdit>> = {},
): ReturnType<typeof useQueuedRunEdit> {
  return {
    editingRunId: null,
    isEditing: false,
    isSaving: false,
    draftTarget: scopeThreadRef(EnvironmentId.make("unused"), ThreadId.make("unused")),
    editingAttachments: null,
    removedEditingAttachments: [],
    beginEdit: vi.fn(),
    cancelEdit: vi.fn(),
    removeEditingAttachment: vi.fn(),
    restoreEditingAttachment: vi.fn(),
    saveEdit: vi.fn(async () => {}),
    canMoveEditToStash: false,
    removeEditedRun: vi.fn(),
    ...overrides,
  };
}

let sequence = 0;
async function setup(overrides: Partial<ComposerSendInput> = {}) {
  const stack = new AsyncDisposableStack();
  try {
    bindings.command.mockReset().mockResolvedValue(AsyncResult.success({ queued: false }));
    const navigate = vi.fn(async () => {});
    vi.mocked(useNavigate).mockReturnValue(navigate);
    vi.mocked(session.readEnvironmentScope).mockReset().mockReturnValue(true);
    vi.mocked(imageCompression.prepareImageForAttachment).mockReset();
    stack.defer(() => {
      vi.mocked(session.readEnvironmentScope).mockReset();
    });
    const before = useComposerDraftStore.getState();
    stack.defer(() => {
      useComposerDraftStore.setState(before, true);
    });
    const storage = new Map<string, string>();
    const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => {
          storage.set(key, value);
        },
        removeItem: (key: string) => {
          storage.delete(key);
        },
      },
    });
    stack.defer(() => {
      if (originalStorage) Object.defineProperty(globalThis, "localStorage", originalStorage);
      else Reflect.deleteProperty(globalThis, "localStorage");
    });
    const environmentId = EnvironmentId.make(`send-owner-${++sequence}`);
    const threadId = ThreadId.make("thread");
    const target = scopeThreadRef(environmentId, threadId);
    const routeKey = scopedThreadKey(target);
    const route = { current: routeKey };
    const instanceId = ProviderInstanceId.make("codex");
    const modelSelection = { instanceId, model: "gpt-5.4" };
    const now = DateTime.makeUnsafe("2026-10-20T00:00:00Z");
    const activeThread = scopeThreadShell(environmentId, {
      id: threadId,
      projectId: ProjectId.make("project"),
      title: "Synthetic thread",
      providerInstanceId: instanceId,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: null,
      lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
      forkedFrom: null,
      createdBy: "user",
      creationSource: "web",
      latestRunId: null,
      activeRunId: null,
      status: "idle",
      pendingRuntimeRequest: null,
      latestVisibleMessage: null,
      latestUserMessageAt: null,
      hasActionableProposedPlan: false,
      itemCount: 1,
      visibleItemCount: 1,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      deletedAt: null,
    });
    const prompt = "$captured Please investigate";
    useComposerDraftStore.getState().setPrompt(target, prompt);
    let context: ReturnType<ChatComposerHandle["getSendContext"]> = {
      pendingAttachments: false,
      answeringPendingUserInput: false,
      prompt,
      images: [],
      files: [],
      terminalContexts: [],
      previewAnnotations: [],
      reviewComments: [],
      threadContexts: [],
      environmentContexts: [],
      selectedPromptEffort: null,
      selectedModelSelection: modelSelection,
      multipleModelSelections: null,
      providerAvailable: true,
      selectedProvider: ProviderDriverKind.make("codex"),
      selectedModel: modelSelection.model,
      selectedProviderModels: [],
      shownPendingApprovalIds: [],
    };
    const noop = () => {};
    const never = async () => {
      throw new Error("This queue operation is not part of the fixture");
    };
    const handle: ChatComposerHandle = {
      // SCIENT-FORK: Scient's handle reports active dictation.
      isVoiceInputActive: () => false,
      acceptsNewAttachments: true,
      requestStop: () => false,
      focusAtEnd: noop,
      focusWhereLeft: noop,
      focusAt: noop,
      addDroppedFiles: noop,
      addDroppedFolders: noop,
      attachFilesToThread: () => null,
      attachLocalFilePathToThread: () => null,
      attachmentLimitFor: () => null,
      hasPendingAttachments: () => countPreparingComposerImages(composerTargetKey(target)) > 0,
      getAttachmentTargetKey: () => composerTargetKey(target),
      insertTextAtEnd: () => true,
      pasteTextAtEnd: () => true,
      citeAssistantText: () => true,
      replyToResponse: () => true,
      citeText: () => true,
      openModelPicker: noop,
      stepReasoningEffort: noop,
      toggleModelPicker: noop,
      openControl: noop,
      isModelPickerOpen: () => false,
      isCaretAtStart: () => true,
      compactContext: noop,
      readSnapshot: () => ({ value: context.prompt, cursor: 0, expandedCursor: 0, contextIds: [] }),
      clearPendingAnswer: vi.fn(),
      resetCursorState: vi.fn(),
      addTerminalContext: noop,
      // Like the composer, a compressing image does not block: the send waits for it.
      getSendContext: () => context,
      validateProviderInput: () => true,
      setMultipleModelSelections: noop,
    };
    const composerImagesRef: Parameters<
      typeof useComposerAttachmentIntake
    >[0]["composerImagesRef"] = { current: [] };
    const composerFilesRef: Parameters<typeof useComposerAttachmentIntake>[0]["composerFilesRef"] =
      { current: [] };
    const input: ComposerSendInput = {
      sideChatDisabledReason: null,
      environmentId,
      routeThreadKey: routeKey,
      currentRouteThreadKeyRef: route,
      serverProjection: null,
      hasHeldQueuedRuns: false,
      onForkLatest: undefined,
      captureSendReadingPosition: () => ({
        atEnd: true,
        firstMessage: false,
        threadKey: routeKey,
        navigationGeneration: 0,
      }),
      frameSubmittedMessage: noop,
      draftId: null,
      draftThread: null,
      activeThread,
      activeThreadKey: routeKey,
      activeThreadBranch: null,
      activeProject: {
        environmentId,
        id: activeThread.projectId,
        title: "Synthetic project",
        workspaceRoot: "/synthetic/send-owner",
        repositoryIdentity: null,
        defaultModelSelection: null,
        scripts: [],
        createdAt: "2026-10-20T00:00:00Z",
        updatedAt: "2026-10-20T00:00:00Z",
      },
      activeProjectIsScratch: false,
      activeProjectDefaultModelSelection: null,
      activeMessageCount: 1,
      isServerThread: true,
      isLocalDraftThread: false,
      isGitRepo: false,
      knownIsGitRepo: false,
      phase: "ready",
      sendEnvMode: "local",
      worktreeRepositories: undefined,
      startFromOrigin: false,
      localCheckoutBranchMismatch: null,
      logicalProjectEnvironments: [],
      providerInstanceEntries: [],
      composerRef: { current: handle },
      composerDraftTarget: target,
      promptRef: { current: prompt },
      feedbackUploadsInFlightRef: { current: new Set() },
      queuedRunEdit: queuedRunEditStub(),
      isRevertingCheckpoint: false,
      threadDetailLoading: false,
      activeEnvironmentUnavailable: false,
      isSendBusy: false,
      sendQueuesBehindSetup: false,
      isDraftHeroState: false,
      panelAnimationsActive: false,
      panelAnimationDurationMs: 0,
      keepFullHistory: true,
      freshSessionAvailable: false,
      resumeCompactionTokens: null,
      usageLimitsKey: null,
      usageLimitsOffered: false,
      openUsageLimits: () => false,
      clearUsageLimitsFor: noop,
      needsLoadBalancing: false,
      loadBalancing: {
        pending: false,
        failed: false,
        environmentId,
        refresh: noop,
        refreshSelection: async () => null,
      },
      readPendingEnvironmentChange: () => null,
      pendingApprovals: [],
      respondingRequestIds: [],
      activePendingUserInput: null,
      onAdvanceActivePendingUserInput: noop,
      onRespondToApproval: never,
      beginLocalDispatch: noop,
      resetLocalDispatch: noop,
      beginWorktreeSetup: () => undefined,
      captureDraftHeroComposerRect: noop,
      setDockedDraftHeroThreadKey: noop,
      setSetupQueueSendThreadKey: noop,
      setOptimisticUserMessages: noop,
      optimisticBlobPreviews: { track: noop, release: noop },
      setFeedbackSubmissionsByThreadKey: noop,
      setThreadError: vi.fn(),
      setKeepFullHistory: noop,
      acknowledgeActiveThreadWoke: noop,
      handleNewThreadInActiveProject: noop,
      persistThreadSettingsForNextTurn: async () => AsyncResult.success(undefined),
      linkCheckoutPullRequest: noop,
      refreshBeforeSend: () => null,
      ...overrides,
    };
    let send: ReturnType<typeof useComposerSend>["onSend"] | undefined;
    let resume: ReturnType<typeof useComposerResume>["onResume"] | undefined;
    let intake:
      | ReturnType<typeof useComposerAttachmentIntake>["addComposerAttachments"]
      | undefined;
    let fanout: ReturnType<typeof useMultipleModelSend> | undefined;
    let preparingImages: ReturnType<typeof usePreparingComposerImages> = [];
    let removeImage:
      | ReturnType<typeof useComposerAttachmentIntake>["removeComposerImage"]
      | undefined;
    function Owner() {
      const preparing = usePreparingComposerImages(composerTargetKey(target));
      const onSend = useComposerSend(input).onSend;
      const sendMultiple = useMultipleModelSend(input);
      const { addComposerAttachments, removeComposerImage } = useComposerAttachmentIntake({
        isPasteAsTextShortcutTaken: () => false,
        environmentId,
        attachmentDraftTarget: target,
        activeThreadId: threadId,
        activePendingProgress: null,
        activePendingIsResponding: false,
        pendingUserInputs: [],
        supportsQuestionAttachments: false,
        isLiteralPendingAnswer: false,
        projectSelectionRequired: false,
        questionAttachmentTarget: null,
        attachmentTargetKey: composerTargetKey(target),
        fileStagingLimit: 100 * 1024 * 1024,
        indirectUploadRoute: null,
        promptRef: input.promptRef,
        composerImagesRef,
        composerFilesRef,
        composerEditorRef: { current: null },
        isRevertingCheckpointRef: { current: false },
        setThreadError: input.setThreadError,
        countReservedAttachments: () => {
          const draft = useComposerDraftStore.getState().getComposerDraft(target);
          return (
            (draft?.images.length ?? 0) +
            (draft?.files.length ?? 0) +
            countPreparingComposerImages(composerTargetKey(target))
          );
        },
        addComposerImage: (image) => useComposerDraftStore.getState().addImages(target, [image]),
        addComposerImagesToDraft: (images) =>
          useComposerDraftStore.getState().addImages(target, images),
        addComposerFilesToDraft: (files, options) =>
          useComposerDraftStore.getState().addFiles(target, files, options),
        removeComposerImageFromDraft: (id) =>
          useComposerDraftStore.getState().removeImage(target, id),
        insertAttachmentReferences: () => true,
      });
      const { onResume } = useComposerResume({
        ...input,
        resumableRunId: RunId.make("resume"),
        canResume: true,
        runtimeMode: "full-access",
        scrollToEnd: noop,
      });
      useLayoutEffect(() => {
        send = onSend;
        resume = onResume;
        intake = addComposerAttachments;
        removeImage = removeComposerImage;
        preparingImages = preparing;
        fanout = sendMultiple;
      }, [onSend, onResume, addComposerAttachments, removeComposerImage, preparing, sendMultiple]);
      return null;
    }
    // Navigation is a command adapter here, not the fixture router.
    stack.use(await render(<Owner />, { router: false }));
    if (!send || !resume || !intake || !fanout || !removeImage)
      throw new Error("The composer owners did not render");
    stack.defer(() => {
      removePreparingComposerImages(
        composerTargetKey(target),
        new Set(preparingImages.map((image) => image.id)),
      );
      draftSendState(routeKey).sendInFlight.current = false;
      draftSendState(routeKey).uncertainSubmissions.current.clear();
    });
    return {
      input,
      send,
      resume,
      intake,
      fanout,
      navigate,
      removeImage,
      get preparingImages() {
        return preparingImages;
      },
      storage,
      route,
      command: bindings.command,
      get context() {
        return context;
      },
      set context(next) {
        context = next;
      },
      [Symbol.asyncDispose]: () => stack.disposeAsync(),
    };
  } catch (error) {
    await stack.disposeAsync();
    throw error;
  }
}

function fanoutInput(fixture: Awaited<ReturnType<typeof setup>>) {
  const project = fixture.input.activeProject;
  const threadId = fixture.input.activeThread?.id;
  if (!project || !threadId) throw new Error("Expected the synthetic thread and project");
  const selection = fixture.context.selectedModelSelection;
  const draftAtSend = useComposerDraftStore
    .getState()
    .getComposerDraft(fixture.input.composerDraftTarget);
  return {
    threadId,
    project,
    branch: "main",
    selections: [selection],
    targets: [{ selection, text: fixture.context.prompt }],
    sendSnapshot: {
      images: [],
      files: [],
      attachments: [],
      terminalContexts: [],
      previewAnnotations: [],
      reviewComments: [],
      threadContexts: [],
      environmentContexts: [],
      replyTo: null,
      agentOnly: false,
      messageText: fixture.context.prompt,
      draftText: fixture.context.prompt,
    },
    createdAt: "2026-10-20T00:00:00Z",
    attachmentsPromise: Promise.resolve([]),
    usesAttachmentUploads: false,
    readFileBlockReason: () => null,
    buildOutgoingMessageContext: () => undefined,
    isCurrentSend: () => true,
    isCurrentDraft: () =>
      fixture.route.current === fixture.input.routeThreadKey &&
      submission.composerSubmissionMatchesDraft(
        draftAtSend,
        useComposerDraftStore.getState().getComposerDraft(fixture.input.composerDraftTarget),
      ),
    selectedScientSkillNames: ["captured"],
    runtimeMode: "full-access",
  } satisfies Parameters<ReturnType<typeof useMultipleModelSend>>[0];
}

describe("mounted composer send admission owner", () => {
  // The command regex itself is covered in ContextWindowMeter.logic.scient.test.ts.
  // regression: f6e88b251e chore(upstream): merge official T3 through 9a391eb3f5
  it.each(["/compact keep the API notes"])(
    "dispatches an instructed compaction once without a preceding bare command: %s",
    async (prompt) => {
      await using fixture = await setup({
        keepFullHistory: false,
        resumeCompactionTokens: 120_000,
      });
      fixture.context = { ...fixture.context, prompt };
      fixture.input.promptRef.current = prompt;
      useComposerDraftStore.getState().setPrompt(fixture.input.composerDraftTarget, prompt);
      await fixture.send();
      expect(fixture.command).toHaveBeenCalledTimes(1);
      expect(fixture.command.mock.calls[0]?.[0].input.message.text).toBe(prompt);
      expect(fixture.command.mock.calls[0]?.[0].input.dispatchMode).toBe("auto");
    },
  );

  it.each(["unchanged", "new text", "retyped same text"] as const)(
    "sends feedback only to the shown request and retains newer typing: %s",
    async (editWhileReplying) => {
      const requestId = RuntimeRequestId.make("feedback-request");
      const reply = Promise.withResolvers<AtomCommandResult<unknown, unknown>>();
      const started = Promise.withResolvers<void>();
      const respond = vi.fn(async () => {
        started.resolve();
        return reply.promise;
      });
      await using fixture = await setup({
        pendingApprovals: [
          {
            requestId,
            requestKind: "command",
            createdAt: "2026-10-24T00:00:00Z",
            responseCapability: "live",
            supportsFeedback: true,
          },
        ],
        onRespondToApproval: respond,
      });
      const prompt = "Keep the tests";
      fixture.context = { ...fixture.context, prompt, shownPendingApprovalIds: [requestId] };
      fixture.input.promptRef.current = prompt;
      useComposerDraftStore.getState().setPrompt(fixture.input.composerDraftTarget, prompt);
      const sending = fixture.send();
      await started.promise;
      await fixture.send();
      if (editWhileReplying !== "unchanged") {
        fixture.input.promptRef.current = "New draft";
        useComposerDraftStore.getState().setPrompt(fixture.input.composerDraftTarget, "New draft");
        if (editWhileReplying === "retyped same text") {
          fixture.input.promptRef.current = prompt;
          useComposerDraftStore.getState().setPrompt(fixture.input.composerDraftTarget, prompt);
        }
      }
      reply.resolve(AsyncResult.success(undefined));
      await sending;
      expect(respond).toHaveBeenCalledExactlyOnceWith(requestId, "decline", prompt);
      expect(fixture.command).not.toHaveBeenCalled();
      expect(
        useComposerDraftStore.getState().getComposerDraft(fixture.input.composerDraftTarget)
          ?.prompt ?? "",
      ).toBe(
        editWhileReplying === "unchanged"
          ? ""
          : editWhileReplying === "new text"
            ? "New draft"
            : prompt,
      );
    },
  );

  it("retains feedback and attachments without declining the request or dispatching a parent turn", async () => {
    const requestId = RuntimeRequestId.make("feedback-with-file");
    const respond = vi.fn();
    await using fixture = await setup({
      pendingApprovals: [
        {
          requestId,
          requestKind: "command",
          createdAt: "2026-10-24T00:00:00Z",
          responseCapability: "live",
          supportsFeedback: true,
        },
      ],
      onRespondToApproval: respond,
    });
    fixture.context = {
      ...fixture.context,
      shownPendingApprovalIds: [requestId],
      files: [
        {
          type: "file",
          id: "paper",
          name: "paper.pdf",
          mimeType: "application/pdf",
          sizeBytes: 3,
          file: new File(["pdf"], "paper.pdf", { type: "application/pdf" }),
        },
      ],
    };
    const before = useComposerDraftStore
      .getState()
      .getComposerDraft(fixture.input.composerDraftTarget);
    await fixture.send();
    expect(respond).not.toHaveBeenCalled();
    expect(fixture.command).not.toHaveBeenCalled();
    expect(
      useComposerDraftStore.getState().getComposerDraft(fixture.input.composerDraftTarget),
    ).toBe(before);
    expect(fixture.input.setThreadError).toHaveBeenLastCalledWith(
      fixture.input.activeThread?.id,
      "Send approval feedback without attachments or added context.",
    );
  });

  it("keeps the feedback draft when the native reply fails", async () => {
    const requestId = RuntimeRequestId.make("failed-feedback");
    const failure = await settlePromise(async () => {
      throw new Error("Reply rejected");
    });
    const respond = vi.fn(async () => failure);
    await using fixture = await setup({
      pendingApprovals: [
        {
          requestId,
          requestKind: "command",
          createdAt: "2026-10-24T00:00:00Z",
          responseCapability: "live",
          supportsFeedback: true,
        },
      ],
      onRespondToApproval: respond,
    });
    fixture.context = { ...fixture.context, shownPendingApprovalIds: [requestId] };
    const before = useComposerDraftStore
      .getState()
      .getComposerDraft(fixture.input.composerDraftTarget);
    await fixture.send();
    expect(respond).toHaveBeenCalledTimes(1);
    expect(fixture.command).not.toHaveBeenCalled();
    expect(
      useComposerDraftStore.getState().getComposerDraft(fixture.input.composerDraftTarget),
    ).toBe(before);
  });

  it.each(["/fork"])(
    "runs the local %s command without declining a shown feedback request",
    async (prompt) => {
      const requestId = RuntimeRequestId.make("local-command-feedback");
      const respond = vi.fn();
      const onForkConversation = vi.fn();
      // The fork opens once the typed command is consumed, as ChatView's `/fork` does.
      const onForkLatest = async (consumeCommand: () => boolean) => {
        if (consumeCommand()) onForkConversation();
      };
      await using fixture = await setup({
        pendingApprovals: [
          {
            requestId,
            requestKind: "command",
            createdAt: "2026-10-24T00:00:00Z",
            responseCapability: "live",
            supportsFeedback: true,
          },
        ],
        onRespondToApproval: respond,
        onForkLatest,
      });
      fixture.context = { ...fixture.context, prompt, shownPendingApprovalIds: [requestId] };
      fixture.input.promptRef.current = prompt;
      useComposerDraftStore.getState().setPrompt(fixture.input.composerDraftTarget, prompt);
      await fixture.send();
      expect(respond).not.toHaveBeenCalled();
      expect(fixture.command).not.toHaveBeenCalled();
      expect(onForkConversation).toHaveBeenCalledTimes(1);
      expect(
        useComposerDraftStore.getState().getComposerDraft(fixture.input.composerDraftTarget)
          ?.prompt ?? "",
      ).toBe("");
    },
  );

  it("drops a removed preparing tile and drains reservations after a rejected conversion", async () => {
    await using fixture = await setup();
    const converted =
      Promise.withResolvers<
        Awaited<ReturnType<typeof imageCompression.prepareImageForAttachment>>
      >();
    vi.mocked(imageCompression.prepareImageForAttachment).mockImplementationOnce(
      () => converted.promise,
    );
    let adding!: Promise<boolean>;
    await act(() => {
      adding = fixture.intake([new File(["image"], "cancelled.png", { type: "image/png" })]);
    });
    const targetKey = composerTargetKey(fixture.input.composerDraftTarget);
    expect(countPreparingComposerImages(targetKey)).toBe(1);
    // The send waits for the image; removing its tile cancels the held send.
    const sending = fixture.send();
    expect(fixture.command).not.toHaveBeenCalled();
    const imageId = fixture.preparingImages[0]!.id;
    await act(() => fixture.removeImage(imageId));
    await sending;
    expect(fixture.command).not.toHaveBeenCalled();
    converted.reject(new Error("decode failed"));
    await adding;
    expect(countPreparingComposerImages(targetKey)).toBe(0);
    expect(
      useComposerDraftStore.getState().getComposerDraft(fixture.input.composerDraftTarget)?.images,
    ).toEqual([]);
    expect(fixture.input.setThreadError).not.toHaveBeenCalledWith(
      fixture.input.activeThread?.id,
      expect.stringContaining("could not be read"),
    );
  });
  it("a send made while an image compresses waits and sends it after the user leaves", async () => {
    await using fixture = await setup();
    const converted =
      Promise.withResolvers<
        Awaited<ReturnType<typeof imageCompression.prepareImageForAttachment>>
      >();
    vi.mocked(imageCompression.prepareImageForAttachment).mockImplementationOnce(
      () => converted.promise,
    );
    const image = new File(["image"], "shot.png", { type: "image/png" });
    let adding!: Promise<boolean>;
    await act(() => {
      adding = fixture.intake([image]);
    });
    const targetKey = composerTargetKey(fixture.input.composerDraftTarget);
    expect(countPreparingComposerImages(targetKey)).toBe(1);
    const sending = fixture.send();
    // The send holds until the compressed image joins the draft.
    await act(async () => {});
    expect(fixture.command).not.toHaveBeenCalled();
    fixture.route.current = "another-route";
    converted.resolve({ ok: true, file: image, recompressed: false });
    await adding;
    await sending;
    expect(fixture.command).toHaveBeenCalledTimes(1);
    expect(fixture.command.mock.calls[0]?.[0].input.message.attachments).toHaveLength(1);
  });

  // As in T3, a paste's files join the draft at once and its images prepare in the strip. A send
  // pressed meanwhile waits for the images, then goes; editing the message cancels the wait.
  describe("a send while a paste with files prepares its images", () => {
    const notes = (text: string, name = "notes.txt") =>
      new File([text], name, { type: "text/plain" });
    const draftOf = (fixture: Awaited<ReturnType<typeof setup>>) =>
      useComposerDraftStore.getState().getComposerDraft(fixture.input.composerDraftTarget);
    const draftFileTexts = (fixture: Awaited<ReturnType<typeof setup>>) =>
      Promise.all((draftOf(fixture)?.files ?? []).map((file) => file.file?.text()));
    const holdImage = () => {
      const converted =
        Promise.withResolvers<
          Awaited<ReturnType<typeof imageCompression.prepareImageForAttachment>>
        >();
      vi.mocked(imageCompression.prepareImageForAttachment).mockImplementationOnce(
        () => converted.promise,
      );
      const image = new File(["image"], "shot.png", { type: "image/png" });
      return {
        image,
        release: () => converted.resolve({ ok: true, file: image, recompressed: false }),
      };
    };
    const stillAttaching = expect.objectContaining({
      title: "Still bringing attached context into this message.",
    });
    // A plain message goes to the room's people when the thread has a room, else to the agent.
    const sendTo = (destination: "agent" | "room") => {
      const post = vi.fn(async () => {});
      const spy = vi.spyOn(roomComposer, "useRoomComposerPost").mockReturnValue({
        appliesAtRender: destination === "room",
        appliesNow: () => destination === "room",
        post,
      });
      return { post, [Symbol.dispose]: () => spy.mockRestore() };
    };

    /** The server takes file uploads, and each attachment uploads at once. */
    const acceptUploads = () => {
      const config = {
        environment: { capabilities: { fileAttachments: { maxUploadBytes: 100 * 1024 * 1024 } } },
      };
      const read = appAtomRegistry.get.bind(appAtomRegistry);
      const configs = vi
        .spyOn(appAtomRegistry, "get")
        .mockImplementation(((atom: Parameters<typeof read>[0]) =>
          atom === environmentServerConfigsAtom ? { get: () => config } : read(atom)) as never);
      const upload = vi
        .mocked(attachmentUploads.startAttachmentUpload)
        .mockImplementation(() => {});
      const refresh = vi
        .mocked(attachmentUploads.refreshExpiredAttachmentUploads)
        .mockResolvedValue(undefined as never);
      const uploaded = vi.mocked(attachmentUploads.getUploadedAttachments).mockImplementation(
        ({ images }) =>
          images.map(({ type, id, name, mimeType, sizeBytes }) => ({
            type,
            id,
            name,
            mimeType,
            sizeBytes,
          })) as never,
      );
      return {
        [Symbol.dispose]: () => {
          for (const spy of [configs, upload, refresh, uploaded]) spy.mockRestore();
        },
      };
    };
    /** A file whose bytes are read only once `gate` resolves, to hold a byte comparison open. */
    const slowNotes = (text: string, gate: Promise<void>) =>
      new (class extends File {
        override slice(...args: Parameters<File["slice"]>) {
          const part = super.slice(...args);
          return Object.assign(part, {
            arrayBuffer: async () => {
              await gate;
              return Blob.prototype.arrayBuffer.call(part);
            },
          });
        }
      })([text], "notes.txt", { type: "text/plain" });
    const sentNames = (
      destination: "agent" | "room",
      fixture: Awaited<ReturnType<typeof setup>>,
      posted: Promise<ReadonlyArray<string>>,
    ) =>
      destination === "agent"
        ? (fixture.command.mock.calls[0]?.[0].input.message.attachments ?? []).map(
            (attachment) => attachment.name,
          )
        : posted;
    /** What the room post would carry, read from the draft as it posts. */
    const capturePost = (
      room: { post: ReturnType<typeof vi.fn> },
      fixture: Awaited<ReturnType<typeof setup>>,
    ) => {
      const posted = Promise.withResolvers<ReadonlyArray<string>>();
      room.post.mockImplementationOnce(async () => {
        const draft = draftOf(fixture);
        posted.resolve([
          ...(draft?.images ?? []).map((image) => image.name),
          ...(draft?.files ?? []).map((file) => file.name),
        ]);
      });
      return posted.promise;
    };

    // The paste's images prepare only after its edited files are read, and the composer refuses
    // a send during the read (T3's pending work), so a send presses after it, as the image prepares.
    it.each(["agent", "room"] as const)(
      "a %s send waits for the image and goes with an edited file read before it",
      async (destination) => {
        using room = sendTo(destination);
        using _uploads = acceptUploads();
        await using fixture = await setup();
        using toast = vi.spyOn(toastManager, "add");
        const draftKey = composerTargetKey(fixture.input.composerDraftTarget);
        await act(() => fixture.intake([notes("abc")]));
        const { image, release } = holdImage();
        const reading = Promise.withResolvers<void>();
        let adding!: Promise<boolean>;
        await act(() => {
          adding = fixture.intake([image, slowNotes("xyz", reading.promise)]);
        });
        expect(pendingDraftWork.has(draftKey)).toBe(true);
        await act(async () => reading.resolve());
        await vi.waitFor(() => expect(pendingDraftWork.has(draftKey)).toBe(false));
        expect(await draftFileTexts(fixture)).toEqual(["abc", "xyz"]);
        const posted = capturePost(room, fixture);
        const sending = fixture.send();
        await act(async () => {});
        expect(fixture.command).not.toHaveBeenCalled();
        expect(room.post).not.toHaveBeenCalled();
        release();
        await adding;
        await sending;
        expect(toast).not.toHaveBeenCalledWith(stillAttaching);
        await vi.waitFor(async () =>
          expect([...(await sentNames(destination, fixture, posted))].toSorted()).toEqual([
            "notes.txt",
            "notes.txt",
            "shot.png",
          ]),
        );
      },
    );

    it.each(["agent", "room"] as const)(
      "cancels a waiting %s send when a file is added after Send",
      async (destination) => {
        using room = sendTo(destination);
        await using fixture = await setup();
        const { image, release } = holdImage();
        let adding!: Promise<boolean>;
        await act(() => {
          adding = fixture.intake([image]);
        });
        const sending = fixture.send();
        await act(async () => {});
        await act(() => fixture.intake([notes("abc")]));
        release();
        await adding;
        await sending;
        expect(fixture.command).not.toHaveBeenCalled();
        expect(room.post).not.toHaveBeenCalled();
        expect(await draftFileTexts(fixture)).toEqual(["abc"]);
        expect(draftOf(fixture)?.images).toHaveLength(1);
      },
    );

    it.each(["agent", "room"] as const)(
      "refuses a held %s send when work claimed during the wait is still pending",
      async (destination) => {
        using room = sendTo(destination);
        await using fixture = await setup();
        using toast = vi.spyOn(toastManager, "add");
        const draftKey = composerTargetKey(fixture.input.composerDraftTarget);
        const { image, release } = holdImage();
        let adding!: Promise<boolean>;
        await act(() => {
          adding = fixture.intake([image]);
        });
        const sending = fixture.send();
        await act(async () => {});
        // A thread dropped meanwhile claims the draft while its transcript downloads.
        pendingDraftWork.begin(draftKey);
        using _work = { [Symbol.dispose]: () => pendingDraftWork.end(draftKey) };
        release();
        await adding;
        await sending;
        expect(fixture.command).not.toHaveBeenCalled();
        expect(room.post).not.toHaveBeenCalled();
        expect(toast).toHaveBeenCalledWith(stillAttaching);
      },
    );

    it.each(["agent", "room"] as const)(
      "a %s send goes at once with the paste's files after its preparing image is removed",
      async (destination) => {
        using room = sendTo(destination);
        using _uploads = acceptUploads();
        await using fixture = await setup();
        using toast = vi.spyOn(toastManager, "add");
        await act(() => fixture.intake([notes("abc")]));
        const { image, release } = holdImage();
        let adding!: Promise<boolean>;
        await act(() => {
          adding = fixture.intake([image, notes("xyz", "data.txt")]);
        });
        await act(() => fixture.removeImage(fixture.preparingImages[0]!.id));
        // Like the composer, the send reads the draft's attachments as it is pressed.
        const composer = fixture.input.composerRef.current!;
        const fixedContext = composer.getSendContext;
        composer.getSendContext = () => ({
          ...fixedContext(),
          images: draftOf(fixture)?.images ?? [],
          files: draftOf(fixture)?.files ?? [],
        });
        const posted = capturePost(room, fixture);
        await fixture.send();
        expect(toast).not.toHaveBeenCalledWith(stillAttaching);
        await vi.waitFor(async () =>
          expect(await sentNames(destination, fixture, posted)).toEqual(["notes.txt", "data.txt"]),
        );
        release();
        await adding;
      },
    );

    it.each(["agent", "room"] as const)(
      "an image-only %s send still waits for the image and goes",
      async (destination) => {
        using room = sendTo(destination);
        await using fixture = await setup();
        using toast = vi.spyOn(toastManager, "add");
        const { image, release } = holdImage();
        let adding!: Promise<boolean>;
        await act(() => {
          adding = fixture.intake([image]);
        });
        const sending = fixture.send();
        await act(async () => {});
        expect(fixture.command).not.toHaveBeenCalled();
        expect(room.post).not.toHaveBeenCalled();
        release();
        await adding;
        await sending;
        expect(toast).not.toHaveBeenCalledWith(stillAttaching);
        if (destination === "room") expect(room.post).toHaveBeenCalledTimes(1);
        else {
          expect(fixture.command).toHaveBeenCalledTimes(1);
          expect(fixture.command.mock.calls[0]?.[0].input.message.attachments).toHaveLength(1);
        }
      },
    );
  });

  it("carries captured settings and skills through fanout without releasing its parent's lock", async () => {
    await using fixture = await setup();
    using _toast = vi.spyOn(toastManager, "add").mockReturnValue("synthetic-fanout-toast");
    const entered = Promise.withResolvers<void>();
    const receipt = Promise.withResolvers<AtomCommandResult<{ queued: boolean }, unknown>>();
    fixture.command.mockImplementationOnce(() => {
      entered.resolve();
      return receipt.promise;
    });
    const lock = draftSendState(fixture.input.routeThreadKey).sendInFlight;
    lock.current = true;
    const sending = fixture.fanout(fanoutInput(fixture));
    await entered.promise;
    expect(lock.current).toBe(true);
    expect(
      useComposerDraftStore.getState().getComposerDraft(fixture.input.composerDraftTarget)
        ?.prompt ?? "",
    ).toBe("");
    receipt.resolve(AsyncResult.success({ queued: false }));
    await sending;
    expect(fixture.command.mock.calls[0]?.[0].input).toMatchObject({
      selectedScientSkillNames: ["captured"],
      modelSelection: { model: "gpt-5.4" },
      runtimeMode: "full-access",
      bootstrap: { prepareWorktree: { requireWorktree: true } },
    });
    expect(lock.current).toBe(true);
  });

  it("allows new fanout authoring while blocking a retry after a lost acknowledgement", async () => {
    await using fixture = await setup();
    using _toast = vi.spyOn(toastManager, "add").mockReturnValue("synthetic-fanout-toast");
    const entered = Promise.withResolvers<void>();
    const receipt = Promise.withResolvers<AtomCommandResult<{ queued: boolean }, unknown>>();
    fixture.command.mockImplementationOnce(() => {
      entered.resolve();
      return receipt.promise;
    });
    const originalPrompt = fixture.context.prompt;
    const sending = fixture.fanout(fanoutInput(fixture));
    await entered.promise;
    useComposerDraftStore
      .getState()
      .setPrompt(fixture.input.composerDraftTarget, "Newer fanout draft");
    const newer = useComposerDraftStore
      .getState()
      .getComposerDraft(fixture.input.composerDraftTarget);
    const failure = await settlePromise(async () => {
      throw new Error("Lost fanout acknowledgement");
    });
    if (failure._tag !== "Failure") throw new Error("Expected a synthetic failure");
    receipt.resolve(failure);
    await sending;
    expect(
      useComposerDraftStore.getState().getComposerDraft(fixture.input.composerDraftTarget),
    ).toBe(newer);
    fixture.context = { ...fixture.context, prompt: "Newer fanout draft" };
    await fixture.fanout(fanoutInput(fixture));
    expect(fixture.command).toHaveBeenCalledTimes(2);
    const first = fixture.command.mock.calls[0]?.[0].input;
    const second = fixture.command.mock.calls[1]?.[0].input;
    expect(first?.message.text).toBe(originalPrompt);
    expect(second?.message.text).toBe("Newer fanout draft");
    expect(second?.threadId).not.toBe(first?.threadId);

    useComposerDraftStore.getState().setPrompt(fixture.input.composerDraftTarget, originalPrompt);
    fixture.context = { ...fixture.context, prompt: originalPrompt };
    await fixture.fanout(fanoutInput(fixture));
    expect(fixture.command).toHaveBeenCalledTimes(2);
    expect(
      useComposerDraftStore.getState().getComposerDraft(fixture.input.composerDraftTarget)?.prompt,
    ).toBe(originalPrompt);
  });
  it("holds one admission lock and keeps settings and skills captured before the send yields", async () => {
    await using fixture = await setup();
    using held = heldSubmissionIdentity();
    const first = fixture.send();
    await vi.waitFor(() => expect(held.identify).toHaveBeenCalledTimes(1));
    await fixture.send();
    expect(held.identify).toHaveBeenCalledTimes(1);
    fixture.context = {
      ...fixture.context,
      prompt: "$later Different prompt",
      selectedModel: "later-model",
      selectedModelSelection: {
        ...fixture.context.selectedModelSelection,
        model: "later-model",
      },
    };
    held.resolve("qitem_held");
    await first;
    expect(
      fixture.command,
      JSON.stringify(vi.mocked(fixture.input.setThreadError).mock.calls),
    ).toHaveBeenCalledTimes(1);
    expect(fixture.command.mock.calls[0]?.[0].input).toMatchObject({
      selectedScientSkillNames: ["captured"],
      modelSelection: { model: "gpt-5.4" },
      runtimeMode: "full-access",
      message: { text: expect.stringContaining("$captured") },
    });
    expect(draftSendState(fixture.input.routeThreadKey).sendInFlight.current).toBe(false);
  });

  it.each(["draft changed", "route left"] as const)(
    "cancels before dispatch when %s while the send prepares",
    async (change) => {
      await using fixture = await setup();
      using held = heldSubmissionIdentity();
      const sending = fixture.send();
      await vi.waitFor(() => expect(held.identify).toHaveBeenCalledTimes(1));
      if (change === "draft changed")
        useComposerDraftStore
          .getState()
          .setPrompt(fixture.input.composerDraftTarget, "Newer draft");
      else fixture.route.current = "another-route";
      const draft = useComposerDraftStore
        .getState()
        .getComposerDraft(fixture.input.composerDraftTarget);
      held.resolve("qitem_held");
      await sending;
      expect(fixture.command).not.toHaveBeenCalled();
      expect(
        useComposerDraftStore.getState().getComposerDraft(fixture.input.composerDraftTarget),
      ).toBe(draft);
      expect(draftSendState(fixture.input.routeThreadKey).sendInFlight.current).toBe(false);
    },
  );

  // SCIENT-FORK:START — `/feedback` opens Send feedback to Scient and never reaches the model.
  const withScientFeedback = async (run: () => Promise<void>) => {
    const host = window as unknown as { desktopBridge?: object };
    const bridge = host.desktopBridge;
    host.desktopBridge = { ...bridge, feedback: {} };
    useFeedbackDraft.setState({ open: false, message: "" });
    try {
      await run();
    } finally {
      if (bridge === undefined) delete host.desktopBridge;
      else host.desktopBridge = bridge;
    }
  };

  it("refuses /feedback with an attachment instead of sending it to the model", async () => {
    await withScientFeedback(async () => {
      const toast = vi.spyOn(toastManager, "add");
      await using fixture = await setup();
      const prompt = "/feedback the export failed";
      useComposerDraftStore.getState().setPrompt(fixture.input.composerDraftTarget, prompt);
      fixture.context = {
        ...fixture.context,
        prompt,
        files: [
          {
            type: "file",
            id: "figure",
            name: "figure.pdf",
            mimeType: "application/pdf",
            sizeBytes: 3,
            file: new File(["pdf"], "figure.pdf", { type: "application/pdf" }),
          },
        ],
      };
      await fixture.send();
      expect(fixture.command).not.toHaveBeenCalled();
      expect(useFeedbackDraft.getState().open).toBe(false);
      expect(toast).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Remove the attachments to send feedback" }),
      );
      toast.mockRestore();
    });
  });
  // SCIENT-FORK:END

  // Send is enabled for a composer that holds only a thread context, so the send must go.
  it("sends a message whose only content is an attached thread", async () => {
    await using fixture = await setup();
    const attached = threadContextRecord(
      scopeThreadRef(fixture.input.environmentId, ThreadId.make("attached")),
      "Attached",
    );
    const prompt = formatInlineContextReference(threadContextReference(attached));
    useComposerDraftStore.getState().setPrompt(fixture.input.composerDraftTarget, prompt);
    fixture.context = { ...fixture.context, prompt, threadContexts: [attached] };
    await fixture.send();
    expect(
      fixture.command,
      JSON.stringify(vi.mocked(fixture.input.setThreadError).mock.calls),
    ).toHaveBeenCalledTimes(1);
  });

  it("sends a direct steer without consuming the unrelated composer draft or files", async () => {
    const queuedRunEdit = queuedRunEditStub({ isEditing: true });
    await using fixture = await setup({ queuedRunEdit });
    fixture.context = {
      ...fixture.context,
      files: [
        {
          type: "file",
          id: "unrelated",
          name: "private-draft.pdf",
          mimeType: "application/pdf",
          sizeBytes: 3,
          file: new File(["pdf"], "private-draft.pdf", { type: "application/pdf" }),
        },
      ],
    };
    const draft = useComposerDraftStore
      .getState()
      .getComposerDraft(fixture.input.composerDraftTarget);
    if (!draft) throw new Error("Expected a synthetic draft");
    await fixture.send(undefined, "auto", "foreground", undefined, {
      directPrompt: "Steer only",
      steer: true,
    });
    expect(
      fixture.command,
      JSON.stringify(vi.mocked(fixture.input.setThreadError).mock.calls),
    ).toHaveBeenCalledTimes(1);
    expect(fixture.command.mock.calls[0]?.[0].input).toMatchObject({
      dispatchMode: "steer",
      selectedScientSkillNames: [],
      message: { text: "Steer only", attachments: [] },
    });
    expect(
      useComposerDraftStore.getState().getComposerDraft(fixture.input.composerDraftTarget),
    ).toBe(draft);
    // The queued message open in the composer is not saved by a direct prompt.
    expect(queuedRunEdit.saveEdit).not.toHaveBeenCalled();
  });

  it("saves the queued message being edited, with its mentions and reply, instead of sending", async () => {
    const queuedRunEdit = queuedRunEditStub({ isEditing: true });
    await using fixture = await setup({ queuedRunEdit });
    const attached = threadContextRecord(
      scopeThreadRef(fixture.input.environmentId, ThreadId.make("attached")),
      "Attached",
    );
    const reply = responseContextRecord({
      citation: {
        version: 1,
        environmentId: fixture.input.environmentId,
        threadId: ThreadId.make("thread"),
        messageId: MessageId.make("answer"),
        text: "The earlier answer",
        start: 0,
        end: 18,
        prefix: "",
        suffix: "",
      },
      itemId: TurnItemId.make("answer-item"),
      subagents: [],
    });
    const prompt = `Look at ${formatInlineContextReference(threadContextReference(attached))}`;
    const target = fixture.input.composerDraftTarget;
    useComposerDraftStore.getState().setPrompt(target, prompt);
    useComposerDraftStore.getState().setReplyTo(target, reply);
    fixture.input.promptRef.current = prompt;
    fixture.context = { ...fixture.context, prompt, threadContexts: [attached] };
    await fixture.send(undefined, "steer", "alternate");
    expect(fixture.command).not.toHaveBeenCalled();
    expect(queuedRunEdit.saveEdit).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        prompt: expect.stringContaining(prompt),
        threadContexts: [attached],
        replyTo: reply,
      }),
      fixture.input.setThreadError,
      { dispatchMode: "steer", submissionIntent: "alternate" },
    );
  });

  it("refuses to save a queued message as a side chat", async () => {
    const queuedRunEdit = queuedRunEditStub({ isEditing: true });
    await using fixture = await setup({ queuedRunEdit, onSideChat: async () => true });
    using toast = vi.spyOn(toastManager, "add");
    const prompt = "/side check this";
    useComposerDraftStore.getState().setPrompt(fixture.input.composerDraftTarget, prompt);
    fixture.input.promptRef.current = prompt;
    fixture.context = { ...fixture.context, prompt };
    await fixture.send();
    expect(queuedRunEdit.saveEdit).not.toHaveBeenCalled();
    expect(fixture.command).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Queued message not updated" }),
    );
  });

  // SCIENT-FORK:START — private composer fixture.
  it.each([false, true])(
    "never consumes an approval on a blocked retry (feedback %s)",
    async (supportsFeedback) => {
      const requestId = RuntimeRequestId.make("retry-approval");
      const respond = vi.fn(async () => AsyncResult.success(undefined));
      await using fixture = await setup({
        pendingApprovals: [
          {
            requestId,
            requestKind: "command",
            createdAt: "2026-10-24T00:00:00Z",
            responseCapability: "live",
            supportsFeedback,
          },
        ],
        onRespondToApproval: respond,
      });
      fixture.context = { ...fixture.context, shownPendingApprovalIds: [requestId] };
      const draft = fixture.input.composerDraftTarget;
      markUnconfirmedDraft(draft, {
        target: composerTargetKey(draft),
        messageId: MessageId.make("missing-id"),
        delivery: "auto",
      });
      await fixture.send();
      expect(respond).not.toHaveBeenCalled();
      expect(fixture.command).not.toHaveBeenCalled();
      expect(useComposerDraftStore.getState().getComposerDraft(draft)?.prompt).toBe(
        fixture.context.prompt,
      );
    },
  );

  it("refuses to silently change a restored queue operation into an explicit steer", async () => {
    await using fixture = await setup();
    const draft = fixture.input.composerDraftTarget;
    markUnconfirmedDraft(draft, {
      target: composerTargetKey(draft),
      messageId: MessageId.make("restored-queue"),
      delivery: "queue",
    });
    await fixture.send(undefined, "auto", "foreground", undefined, { steer: true });
    expect(fixture.command).not.toHaveBeenCalled();
    expect(fixture.input.setThreadError).toHaveBeenCalledWith(
      fixture.input.activeThread?.id,
      expect.stringContaining("Delivery is unconfirmed"),
    );
    expect(useComposerDraftStore.getState().getComposerDraft(draft)?.prompt).toBe(
      fixture.context.prompt,
    );
  });

  it("keeps explicit steer identity on an unchanged retry and isolates ordinary sends", async () => {
    await using fixture = await setup();
    const failed = await settlePromise(async () => {
      throw new Error("Lost reply");
    });
    if (failed._tag !== "Failure") throw new Error("Expected synthetic failure");
    fixture.command.mockResolvedValueOnce(failed).mockResolvedValueOnce(failed);
    const send = (steer: boolean) =>
      fixture.send(undefined, "auto", "foreground", undefined, {
        directPrompt: "Compare the samples",
        steer,
      });
    await send(true);
    await send(false);
    await send(true);
    const [first, ordinary, retry] = fixture.command.mock.calls.map(([{ input }]) => input);
    expect(first?.dispatchMode).toBe("steer");
    expect(ordinary?.commandId).not.toBe(first?.commandId);
    expect(retry?.commandId).toBe(first?.commandId);
    expect(retry?.message.messageId).toBe(first?.message.messageId);
  });
  // SCIENT-FORK:END

  it("reuses the journal's command and message identity after a lost acknowledgement", async () => {
    await using fixture = await setup();
    const failed = await settlePromise(async () => {
      throw new Error("Lost acknowledgement");
    });
    if (failed._tag !== "Failure") throw new Error("Expected synthetic failure");
    fixture.command.mockResolvedValueOnce(failed);
    await fixture.send();
    const first = fixture.command.mock.calls[0]?.[0];
    expect(first, JSON.stringify(vi.mocked(fixture.input.setThreadError).mock.calls)).toBeDefined();
    expect(
      useComposerDraftStore.getState().getComposerDraft(fixture.input.composerDraftTarget)?.prompt,
    ).toBe("$captured Please investigate");
    await fixture.send();
    const retry = fixture.command.mock.calls[1]?.[0];
    expect(retry?.input.commandId).toBe(first?.input.commandId);
    expect(retry?.input.message.messageId).toBe(first?.input.message.messageId);
    expect(
      fixture.storage.has(
        `scient-queue-submission:${composerTargetKey(fixture.input.composerDraftTarget)}`,
      ),
    ).toBe(false);
  });
  it("sends the same draft under a new identity after the server durably rejected it", async () => {
    await using fixture = await setup();
    fixture.command.mockImplementationOnce((packet) =>
      settlePromise(async () => {
        throw new OrchestrationV2DispatchCommandError({
          commandId: packet.input.commandId!,
          commandType: "message.dispatch",
          message: "Command was previously rejected.",
          commandDisposition: "rejected",
        });
      }),
    );
    // SCIENT-FORK:START — keep attribution through a real composer restore and retry.
    const receipt: string[] = [];
    const options = {
      admission: (step: string) => {
        receipt.push(step);
      },
    };
    await fixture.send(undefined, "auto", "foreground", undefined, options);
    expect(receipt).toEqual(["cleared", "attempted", "rejected", "restored", "settled"]);
    // SCIENT-FORK:END
    const first = fixture.command.mock.calls[0]?.[0];
    expect(first?.input.commandId).toMatch(/^composer-submission:qitem_/);
    expect(
      useComposerDraftStore.getState().getComposerDraft(fixture.input.composerDraftTarget)?.prompt,
    ).toBe("$captured Please investigate");
    // SCIENT-FORK:START
    receipt.length = 0;
    await fixture.send(undefined, "auto", "foreground", undefined, options);
    expect(receipt).toEqual(["cleared", "attempted", "accepted", "settled"]);
    // SCIENT-FORK:END
    const retry = fixture.command.mock.calls[1]?.[0];
    expect(retry?.input.commandId).toMatch(/^composer-submission:qitem_/);
    expect(retry?.input.commandId).not.toBe(first?.input.commandId);
    expect(retry?.input.message.messageId).not.toBe(first?.input.message.messageId);
  });

  it("keeps a newer draft when an ordinary acknowledgement arrives late", async () => {
    await using fixture = await setup({});
    const admitted = Promise.withResolvers<void>();
    const receipt = Promise.withResolvers<AtomCommandResult<{ queued: boolean }, unknown>>();
    fixture.command.mockImplementationOnce(() => {
      admitted.resolve();
      return receipt.promise;
    });
    const sending = fixture.send();
    await admitted.promise;
    useComposerDraftStore.getState().setPrompt(fixture.input.composerDraftTarget, "Newer question");
    const newerDraft = useComposerDraftStore
      .getState()
      .getComposerDraft(fixture.input.composerDraftTarget);
    receipt.resolve(AsyncResult.success({ queued: false }));
    await sending;
    expect(
      useComposerDraftStore.getState().getComposerDraft(fixture.input.composerDraftTarget)?.prompt,
    ).toBe("Newer question");
    expect(draftSendState(fixture.input.routeThreadKey).sendInFlight.current).toBe(false);
    expect(
      useComposerDraftStore.getState().getComposerDraft(fixture.input.composerDraftTarget),
    ).toBe(newerDraft);
  });

  it.each(["empty composer", "newer draft"] as const)(
    "clears the draft as the message shows and returns a failed send: %s",
    async (meanwhile) => {
      await using fixture = await setup({});
      const dispatched = Promise.withResolvers<void>();
      const receipt = Promise.withResolvers<AtomCommandResult<{ queued: boolean }, unknown>>();
      fixture.command.mockImplementationOnce(() => {
        dispatched.resolve();
        return receipt.promise;
      });
      using toast = vi.spyOn(toastManager, "add").mockReturnValue("synthetic-failed-send-toast");
      const draftOf = () =>
        useComposerDraftStore.getState().getComposerDraft(fixture.input.composerDraftTarget);
      const sending = fixture.send();
      await dispatched.promise;
      expect(draftOf()?.prompt ?? "").toBe("");
      if (meanwhile === "newer draft")
        useComposerDraftStore
          .getState()
          .setPrompt(fixture.input.composerDraftTarget, "Newer question");
      const newerDraft = draftOf();
      const failed = await settlePromise(async () => {
        throw new Error("Synthetic rejection");
      });
      if (failed._tag !== "Failure") throw new Error("Expected synthetic failure");
      receipt.resolve(failed);
      await sending;
      if (meanwhile === "empty composer") {
        expect(draftOf()?.prompt).toBe("$captured Please investigate");
        expect(toast).not.toHaveBeenCalled();
      } else {
        expect(draftOf()).toBe(newerDraft);
        expect(toast).toHaveBeenCalledOnce();
        useComposerDraftStore.getState().setPrompt(fixture.input.composerDraftTarget, "");
        // An unmounted composer leaves its route ref behind; recovery must not depend on it.
        fixture.route.current = "unmounted";
        const recovery = toast.mock.calls[0]![0] as { actionProps: { onClick: () => void } };
        recovery.actionProps.onClick();
        expect(draftOf()?.prompt).toBe("$captured Please investigate");
      }
      expect(draftSendState(fixture.input.routeThreadKey).sendInFlight.current).toBe(false);
    },
  );

  // SCIENT-FORK:START — exercise the send and recovery action with the private setup fixture.
  it.each([
    { event: false, newer: true },
    { event: true, newer: true },
    { event: false, newer: false },
    { event: true, newer: false },
  ])(
    "recovers a failed send after a remote save (event: $event, new message: $newer)",
    async ({ event, newer }) => {
      const {
        COMPOSER_DRAFT_STORAGE_KEY,
        COMPOSER_DRAFT_STORAGE_VERSION,
        flushComposerDraftPersistence,
      } = await import("../../composerDraftStore");
      // The draft module captured this storage before setup installed the command fixture's storage.
      const storage = window.localStorage;
      const previous = storage.getItem(COMPOSER_DRAFT_STORAGE_KEY);
      using _restore = {
        [Symbol.dispose]() {
          if (previous === null) storage.removeItem(COMPOSER_DRAFT_STORAGE_KEY);
          else storage.setItem(COMPOSER_DRAFT_STORAGE_KEY, previous);
        },
      };
      await using fixture = await setup({});
      const target = fixture.input.composerDraftTarget;
      const key = fixture.input.routeThreadKey;
      const draft = () => useComposerDraftStore.getState().getComposerDraft(target);
      using toast = vi.spyOn(toastManager, "add").mockReturnValue("synthetic-recovery");
      flushComposerDraftPersistence();
      const original = "$captured Please investigate";
      const saveRemote = (prompt: string, runtimeMode: string) => {
        storage.setItem(
          COMPOSER_DRAFT_STORAGE_KEY,
          JSON.stringify({
            version: COMPOSER_DRAFT_STORAGE_VERSION,
            state: {
              draftsByThreadKey: { [key]: { prompt, attachments: [], runtimeMode } },
              draftThreadsByThreadKey: {},
              logicalProjectDraftThreadKeyByLogicalProjectKey: {},
            },
          }),
        );
      };
      fixture.command.mockImplementationOnce(async () => {
        expect(draft()?.prompt ?? "").toBe("");
        expect(useComposerDraftStore.getState().sendingDraftsByThreadKey[key]).toBeDefined();
        saveRemote(newer ? "Newer question" : original, "approval-required");
        if (event)
          window.dispatchEvent(new StorageEvent("storage", { key: COMPOSER_DRAFT_STORAGE_KEY }));
        return AsyncResult.failure(Cause.fail(new Error("Synthetic rejection")));
      });
      await fixture.send();
      flushComposerDraftPersistence();
      expect(draft()?.runtimeMode).toBe("approval-required");
      if (!newer) {
        expect(toast).not.toHaveBeenCalled();
        expect(draft()?.prompt).toBe(original);
        expect(
          JSON.parse(storage.getItem(COMPOSER_DRAFT_STORAGE_KEY)!).state.draftsByThreadKey[key],
        ).toMatchObject({ prompt: original, runtimeMode: "approval-required" });
        return;
      }
      expect(draft()?.prompt).toBe("Newer question");
      expect(
        JSON.parse(storage.getItem(COMPOSER_DRAFT_STORAGE_KEY)!).state.draftsByThreadKey[key]
          .prompt,
      ).toBe("Newer question");
      expect(toast).toHaveBeenCalledOnce();
      const recovery = toast.mock.calls[0]![0] as { actionProps: { onClick: () => void } };
      useComposerDraftStore.getState().clearComposerContent(target);
      saveRemote("Newer question", "full-access");
      recovery.actionProps.onClick();
      expect(draft()).toMatchObject({ prompt: original, runtimeMode: "full-access" });
    },
  );
  // SCIENT-FORK:END

  it("does not frame or publish a stale draft while its submission identity is prepared", async () => {
    const frameSubmittedMessage = vi.fn();
    const setOptimisticUserMessages = vi.fn();
    await using fixture = await setup({ frameSubmittedMessage, setOptimisticUserMessages });
    const entered = Promise.withResolvers<void>();
    const fingerprint = Promise.withResolvers<ArrayBuffer>();
    using _digest = vi.spyOn(crypto.subtle, "digest").mockImplementationOnce(() => {
      entered.resolve();
      return fingerprint.promise;
    });
    const sending = fixture.send();
    await entered.promise;
    useComposerDraftStore.getState().setPrompt(fixture.input.composerDraftTarget, "Newer question");
    fingerprint.resolve(new ArrayBuffer(32));
    await sending;
    expect(fixture.command).not.toHaveBeenCalled();
    expect(frameSubmittedMessage).not.toHaveBeenCalled();
    expect(setOptimisticUserMessages).not.toHaveBeenCalled();
  });

  it("does not start a continuation after leaving during its settings update", async () => {
    const entered = Promise.withResolvers<void>();
    const settings = Promise.withResolvers<AtomCommandResult<void, unknown>>();
    await using fixture = await setup({
      persistThreadSettingsForNextTurn: () => {
        entered.resolve();
        return settings.promise;
      },
    });
    const resuming = fixture.resume();
    await entered.promise;
    fixture.route.current = "another-route";
    settings.resolve(AsyncResult.success(undefined));
    await resuming;
    expect(fixture.command).not.toHaveBeenCalled();
    expect(draftSendState(fixture.input.routeThreadKey).sendInFlight.current).toBe(false);
  });

  it("rechecks current image bytes after conversion and refuses only the image", async () => {
    await using fixture = await setup();
    const converted =
      Promise.withResolvers<
        Awaited<ReturnType<typeof imageCompression.prepareImageForAttachment>>
      >();
    vi.mocked(imageCompression.prepareImageForAttachment).mockImplementationOnce(
      () => converted.promise,
    );
    const image = new File(["image"], "diagram.png", { type: "image/png" });
    const adding = fixture.intake([
      new File(["pdf"], "paper.pdf", { type: "application/pdf" }),
      image,
    ]);
    // Only inline images use the quota. A file attachment can have an image MIME type too.
    const bytes = new Blob([new Uint8Array(10 * 1024 * 1024)]);
    const ready = Array.from({ length: 8 }, (_, index) => {
      const file = new File([bytes], `ready-${index}.png`, { type: "image/png" });
      return {
        type: "image" as const,
        id: `ready-${index}`,
        name: file.name,
        mimeType: file.type,
        sizeBytes: file.size,
        file,
        previewUrl: `blob:${file.name}`,
      };
    });
    useComposerDraftStore.getState().addImages(fixture.input.composerDraftTarget, ready);
    converted.resolve({ ok: true, file: image, recompressed: false });
    await adding;
    // The paste's file joined at once; only the image that no longer fits is left out.
    const draft = useComposerDraftStore
      .getState()
      .getComposerDraft(fixture.input.composerDraftTarget);
    expect(draft?.files.map((file) => file.name)).toEqual(["paper.pdf"]);
    expect(draft?.images.map((image) => image.id)).toEqual(ready.map((image) => image.id));
    expect(fixture.input.setThreadError).toHaveBeenLastCalledWith(
      fixture.input.activeThread?.id,
      expect.stringContaining("80 MiB"),
    );
    expect(countPreparingComposerImages(composerTargetKey(fixture.input.composerDraftTarget))).toBe(
      0,
    );
  });

  // SCIENT-FORK:START — shared agent-dispatch boundary for explicit agent requests and annotations.
  it("routes targetAgent sends and preview annotations to model setup instead of room or dispatch", async () => {
    const roomPost = vi.fn(async () => {});
    using _room = vi.spyOn(roomComposer, "useRoomComposerPost").mockReturnValue({
      appliesAtRender: true,
      appliesNow: () => true,
      post: roomPost,
    });
    const showModelSetup = vi.fn();
    await using fixture = await setup();
    const originalGetSendContext = fixture.input.composerRef.current!.getSendContext;
    fixture.input.composerRef.current!.getSendContext = () => ({
      ...originalGetSendContext(),
      needsModelSetup: true,
    });
    fixture.input.composerRef.current!.showModelSetup = showModelSetup;

    // Explicit agent request (e.g. Overleaf "Ask the agent") skips room posting and asks for setup.
    fixture.input.promptRef.current = "Resolve conflicts in main.tex";
    useComposerDraftStore
      .getState()
      .setPrompt(fixture.input.composerDraftTarget, "Resolve conflicts in main.tex");
    await fixture.send(undefined, "auto", "foreground", undefined, { targetAgent: true });
    expect(roomPost).not.toHaveBeenCalled();
    expect(fixture.command).not.toHaveBeenCalled();
    expect(showModelSetup).toHaveBeenCalledTimes(1);

    // Direct preview annotation send stages the annotation and asks for setup instead of dispatching.
    fixture.input.promptRef.current = "";
    useComposerDraftStore.getState().setPrompt(fixture.input.composerDraftTarget, "");
    const annotation = {
      id: "ann-setup-1",
      pageUrl: "http://localhost:3000",
      pageTitle: "App",
      comment: "Fix spacing",
      elements: [],
      regions: [],
      strokes: [],
      styleChanges: [],
      screenshot: null,
      createdAt: "2026-11-29T00:00:00.000Z",
    };
    await fixture.send(undefined, "auto", "foreground", { annotation, image: null });
    expect(roomPost).not.toHaveBeenCalled();
    expect(fixture.command).not.toHaveBeenCalled();
    expect(showModelSetup).toHaveBeenCalledTimes(2);
    const staged = useComposerDraftStore
      .getState()
      .getComposerDraft(fixture.input.composerDraftTarget);
    expect(staged?.previewAnnotations.some((entry) => entry.id === annotation.id)).toBe(true);
    // Its context only goes to the agent, so the retry after setup must not post to the room.
    expect(staged?.agentOnly).toBe(true);
  });

  it("restores a rejected annotation send as the agent's", async () => {
    await using fixture = await setup();
    fixture.command.mockResolvedValueOnce(AsyncResult.failure(Cause.fail(new Error("Busy"))));
    const annotation = {
      id: "ann-rejected",
      pageUrl: "http://localhost:3000",
      pageTitle: "App",
      comment: "Fix spacing",
      elements: [],
      regions: [],
      strokes: [],
      styleChanges: [],
      screenshot: null,
      createdAt: "2026-11-29T00:00:00.000Z",
    };
    await fixture.send(undefined, "auto", "foreground", { annotation, image: null });
    expect(fixture.command).toHaveBeenCalledOnce();
    const restored = useComposerDraftStore
      .getState()
      .getComposerDraft(fixture.input.composerDraftTarget);
    expect(restored?.previewAnnotations.map((entry) => entry.id)).toEqual([annotation.id]);
    expect(restored?.agentOnly).toBe(true);
  });

  // SCIENT-FORK:END
});
