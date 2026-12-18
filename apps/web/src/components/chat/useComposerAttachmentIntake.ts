import { stageComposerAttachmentBatch } from "./composerAttachmentStaging";
import { composerDraftAttachmentFacts } from "./composerAttachmentFiles";
import { questionAttachmentDraftId } from "../../questionAttachments";
import { useMessages, msg } from "gt-react";
import { getFormattingLocale } from "~/i18n/runtime";
import type { ChatComposerProps } from "./ChatComposer";
import {
  type ChatFileAttachment,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
} from "@t3tools/contracts";
import {
  type ComposerContextReference,
  collectInlineContextIds,
  stripInlineContextReferences,
} from "~/lib/composerContextReferences";
import {
  type ComposerFileAttachment,
  type ComposerImageAttachment,
  type DraftId,
  composerFileDedupKey,
  composerFileMatchesReattachMarker,
  composerFileNeedsReattach,
  composerTargetKey,
  useComposerDraftStore,
} from "../../composerDraftStore";
import { type ComposerPromptEditorHandle } from "../ComposerPromptEditorTiptap";
import type { PendingUserInputProgress } from "../../pendingUserInput";
import type { ComposerAttachmentInsertion } from "../composerAttachmentInsertion";
import { type PendingUserInput } from "../../session-logic";
import {
  changeQuestionAttachmentPreparation,
  useQuestionAttachmentPreparation,
} from "../../questionAttachments";
import {
  classifyComposerAttachmentFile,
  composerFileAttachmentMimeType,
  composerFilesHaveSameBytes,
  composerImageSourceKey,
  normalizeComposerImageFileMimeType,
} from "./composerAttachmentFiles";
import {
  fileAttachmentTooLargeMessage,
  formatAttachmentSize,
} from "@t3tools/client-runtime/state/attachments";
import { fileContextReference, imageContextReference } from "~/lib/composerContextRecords";
import { isMacPlatform, randomUUID } from "~/lib/utils";
import {
  nextPastedTextFileName,
  pastedTextDisposition,
  wouldTextPasteExceedLimit,
} from "@t3tools/client-runtime/text-paste";
import { readResizeImageAttachments } from "../../hooks/useResizeImageAttachments";
import { MAX_COMPRESSIBLE_SOURCE_BYTES } from "../../lib/imageCompression";
import { requestConfirmDialog } from "~/confirmDialog";
import { toastManager } from "../ui/toast";
import type { RefObject } from "react";
import { serializeComposerImages } from "./composerImagePersistence";
import { pendingDraftWork } from "./pendingDraftWork";
import {
  addPreparingComposerImages,
  getPreparingComposerImages,
  isPreparingComposerImage,
  joinPreparedImagesToDraft,
  movedPreparingImageThread,
  removePreparingComposerImages,
} from "./preparingComposerImages";

export interface LocalFilePathFallbackEntry {
  readonly path: string;
  readonly fallbackError: string;
  /** Set when the path only saves a copy: the file uploads if its path cannot be used. */
  readonly file?: File;
}

/**
 * Takes files into the draft: validates and reserves slots, compresses images, inserts
 * their inline chips, folds large pastes into text attachments, and confirms removing a referenced image.
 */
export function useComposerAttachmentIntake(input: {
  readonly environmentId: ChatComposerProps["environmentId"];
  readonly activeThreadId: ChatComposerProps["activeThreadId"];
  readonly activePendingProgress: PendingUserInputProgress | null;
  readonly activePendingIsResponding: boolean;
  readonly pendingUserInputs: ReadonlyArray<PendingUserInput>;
  readonly supportsQuestionAttachments: boolean;
  readonly isLiteralPendingAnswer: boolean;
  readonly projectSelectionRequired: boolean;
  readonly questionAttachmentTarget: DraftId | null;
  readonly attachmentTargetKey: string;
  readonly attachmentDraftTarget: ChatComposerProps["composerDraftTarget"];
  readonly fileStagingLimit: number | null;
  /** Attachments the message keeps outside the draft, such as a queued message's while it is edited. */
  readonly existingAttachmentNames?: ReadonlyArray<string> | undefined;
  readonly promptRef: ChatComposerProps["promptRef"];
  readonly composerImagesRef: ChatComposerProps["composerImagesRef"];
  readonly composerFilesRef: ChatComposerProps["composerFilesRef"];
  readonly composerEditorRef: RefObject<ComposerPromptEditorHandle | null>;
  readonly isRevertingCheckpointRef: RefObject<boolean>;
  readonly setThreadError: ChatComposerProps["setThreadError"];
  readonly countReservedAttachments: () => number;
  readonly addComposerImage: (image: ComposerImageAttachment) => string[];
  readonly addComposerImagesToDraft: (images: ComposerImageAttachment[]) => string[];
  /** Added ids get inline chips; committed ids also count files that replaced reattach markers. */
  readonly addComposerFilesToDraft: (
    files: ComposerFileAttachment[],
    options?: { readonly allowDuplicates?: boolean },
  ) => {
    readonly addedIds: ReadonlyArray<string>;
    readonly committedIds: ReadonlyArray<string>;
  };
  readonly removeComposerImageFromDraft: (imageId: string) => void;
  readonly insertAttachmentReferences: (
    references: ReadonlyArray<ComposerContextReference>,
    selection?: { start: number; end: number },
    pendingInsertion?: ComposerAttachmentInsertion,
    focus?: boolean,
  ) => boolean;
  /** `replacesUpload` asks for a path only where the backend is known to share this disk. */
  readonly createLocalFileFallbackPathResolver?: () =>
    | ((file: File, replacesUpload: boolean) => string | null)
    | null;
  readonly insertLocalFileFallbackPaths?: (
    entries: ReadonlyArray<LocalFilePathFallbackEntry>,
    options: {
      readonly originTargetKey: string;
      readonly selection?: { start: number; end: number };
      readonly focus?: boolean;
    },
  ) => Promise<{
    readonly insertedCount: number;
    readonly failedEntries: ReadonlyArray<LocalFilePathFallbackEntry>;
    /** The editor moved to another draft before the paths could go in. */
    readonly draftLeft?: boolean;
  }>;
}) {
  const m = useMessages();
  const {
    activeThreadId,
    activePendingProgress,
    activePendingIsResponding,
    pendingUserInputs,
    supportsQuestionAttachments,
    isLiteralPendingAnswer,
    projectSelectionRequired,
    questionAttachmentTarget,
    attachmentTargetKey,
    attachmentDraftTarget,
    fileStagingLimit,
    existingAttachmentNames,
    promptRef,
    composerImagesRef,
    composerFilesRef,
    composerEditorRef,
    isRevertingCheckpointRef,
    setThreadError,
    countReservedAttachments,
    addComposerImage,
    addComposerImagesToDraft,
    addComposerFilesToDraft,
    removeComposerImageFromDraft,
    insertAttachmentReferences,
    createLocalFileFallbackPathResolver,
    insertLocalFileFallbackPaths,
  } = input;
  const { environmentId } = input;
  const getComposerDraft = useComposerDraftStore((store) => store.getComposerDraft);
  const otherQuestionAttachmentKeys = () => {
    const questionRequest = pendingUserInputs[0];
    return questionAttachmentTarget && questionRequest && activeThreadId
      ? questionRequest.questions
          .map((question) =>
            questionAttachmentDraftId(
              environmentId,
              activeThreadId,
              questionRequest.requestId,
              question.id,
            ),
          )
          .filter((key) => key !== questionAttachmentTarget)
      : [];
  };
  /** Resolves with whether inline references were inserted and how many attachments the draft took. */
  const stageComposerAttachments = async (
    files: File[],
    options?: {
      readonly source?: ChatFileAttachment["source"];
      readonly selection?: { start: number; end: number };
      readonly skipImageInlineChip?: boolean;
      readonly focus?: boolean;
    },
  ): Promise<{ readonly inserted: boolean; readonly staged: number }> => {
    const notStaged = { inserted: false, staged: 0 };
    if (!activeThreadId || files.length === 0 || isRevertingCheckpointRef.current) return notStaged;
    if (
      pendingUserInputs.length > 0 &&
      (!supportsQuestionAttachments ||
        activePendingProgress?.activeQuestion?.allowCustomAnswer === false ||
        activePendingIsResponding)
    ) {
      toastManager.add({
        type: "error",
        title: m(msg("This question cannot accept attachments.")),
      });
      return notStaged;
    }
    // Captured before the awaits below: the user may switch threads while a
    // large image is being compressed, and the attachments and errors belong
    // to the thread the paste happened in.
    const threadId = activeThreadId;
    const imageAttachmentsGetChips =
      !options?.skipImageInlineChip &&
      (options?.selection !== undefined ||
        pendingUserInputs.length > 0 ||
        projectSelectionRequired ||
        stripInlineContextReferences(promptRef.current).trim().length > 0);

    // Validation happens synchronously so concurrent pastes see each other:
    // accepted files reserve their attachment slots (as preparing images)
    // before the first await, keeping the total under the limit.
    let reservedCount = countReservedAttachments();
    // A pick that matches a needs-reattach marker replaces it in the draft, so
    // it must not consume a slot; a draft full of markers would otherwise hit
    // the capacity error before the replacement path could run.
    const reattachMarkers = composerFilesRef.current.filter(composerFileNeedsReattach);
    const replacedReattachMarkerIds = new Set<string>();
    const localPathFallbacks: LocalFilePathFallbackEntry[] = [];
    let resolveFallbackPath:
      | ((file: File, replacesUpload: boolean) => string | null)
      | null
      | undefined;
    const acceptedImages: File[] = [];
    const acceptedFiles: ComposerFileAttachment[] = [];
    let error: string | null = null;
    const attachmentLimitError = m(
      msg`You can attach up to ${{ max: PROVIDER_SEND_TURN_MAX_ATTACHMENTS }} files per message.`,
    );
    const fileAttachment = (file: File): ComposerFileAttachment => {
      const mimeType = composerFileAttachmentMimeType(file);
      const attachmentFile =
        file.type === mimeType
          ? file
          : new File([file], file.name, { type: mimeType, lastModified: file.lastModified });
      return {
        type: "file",
        id: randomUUID(),
        name: attachmentFile.name.trim() ? attachmentFile.name : "file",
        mimeType,
        sizeBytes: attachmentFile.size,
        file: attachmentFile,
        ...(options?.source ? { source: options.source } : {}),
      };
    };
    for (const file of files) {
      const attachmentKind = classifyComposerAttachmentFile(file);
      const fileMimeType =
        attachmentKind === "file" ? composerFileAttachmentMimeType(file) : file.type;
      // Rejected before it reserves a slot that a readable image later in the batch needs.
      if (attachmentKind === "image" && file.size === 0) {
        error = m(msg`'${{ name: file.name }}' could not be read as an image.`);
        continue;
      }
      const normalizedImage =
        attachmentKind === "image" ? normalizeComposerImageFileMimeType(file) : null;
      const unstageableError =
        attachmentKind === "file" && fileStagingLimit === null
          ? m(msg("This server does not support file attachments."))
          : attachmentKind === "file" && fileStagingLimit !== null && file.size > fileStagingLimit
            ? fileAttachmentTooLargeMessage(file.name, fileStagingLimit, m)
            : // SCIENT-FORK: non-vision image formats are files here, so no unsupported-image kind.
              normalizedImage !== null && file.size > MAX_COMPRESSIBLE_SOURCE_BYTES
              ? m(msg`'${{ name: file.name }}' is too large to attach, even after compression.`)
              : null;
      const matchingReattachMarker =
        attachmentKind === "file"
          ? reattachMarkers.find(
              (marker) =>
                !replacedReattachMarkerIds.has(marker.id) &&
                composerFileMatchesReattachMarker(marker, {
                  name: file.name.trim() ? file.name : "file",
                  mimeType: fileMimeType,
                  sizeBytes: file.size,
                }),
            )
          : undefined;
      let localFallbackPath: string | null = null;
      // A direct route would upload a file past the usual cap; its path avoids the copy. A pick
      // that restores a needs-reattach marker uploads, or the marker would stay broken.
      const fallbackError =
        unstageableError ??
        (attachmentKind === "file" &&
        file.size > PROVIDER_SEND_TURN_MAX_FILE_BYTES &&
        !matchingReattachMarker
          ? fileAttachmentTooLargeMessage(file.name, PROVIDER_SEND_TURN_MAX_FILE_BYTES, m)
          : null);
      if (fallbackError !== null && insertLocalFileFallbackPaths && file.size > 0) {
        if (resolveFallbackPath === undefined) {
          resolveFallbackPath = createLocalFileFallbackPathResolver?.() ?? null;
        }
        localFallbackPath = resolveFallbackPath?.(file, unstageableError === null) ?? null;
      }
      if (localFallbackPath !== null && fallbackError !== null) {
        localPathFallbacks.push({
          path: localFallbackPath,
          fallbackError,
          ...(unstageableError === null ? { file } : {}),
        });
        continue;
      }
      if (matchingReattachMarker) {
        replacedReattachMarkerIds.add(matchingReattachMarker.id);
      }
      if (!matchingReattachMarker && reservedCount >= PROVIDER_SEND_TURN_MAX_ATTACHMENTS) {
        error = attachmentLimitError;
        continue;
      }
      if (attachmentKind !== "file" && unstageableError !== null) {
        error = unstageableError;
        continue;
      }
      if (normalizedImage !== null) {
        acceptedImages.push(normalizedImage);
      } else {
        if (fileStagingLimit === null) {
          error = unstageableError;
          continue;
        }
        if (file.size <= 0) {
          error = m(msg`'${{ name: file.name }}' is empty or could not be read.`);
          continue;
        }
        if (file.size > fileStagingLimit) {
          error = unstageableError;
          continue;
        }
        acceptedFiles.push(fileAttachment(file));
      }
      if (!matchingReattachMarker) {
        reservedCount += 1;
      }
    }
    setThreadError(threadId, error);
    // The store drops a repeated image only after compressing it, so a likely repeat prepares
    // without a tile instead of flashing one. Only the store decides it is a duplicate.
    const imageSourceKeys = new Set(
      [...composerImagesRef.current, ...getPreparingComposerImages(attachmentTargetKey)].map(
        (image) => composerImageSourceKey(image.file),
      ),
    );
    // The draft image reuses its placeholder's id and thumbnail so the strip tile stays exactly
    // as it is when the compressed file replaces it.
    const preparingImages = acceptedImages.map((file) => {
      const sourceKey = composerImageSourceKey(file);
      const hidden = imageSourceKeys.has(sourceKey);
      imageSourceKeys.add(sourceKey);
      return { id: randomUUID(), name: file.name.trim() ? file.name : "image", file, hidden };
    });
    if (preparingImages.length > 0)
      addPreparingComposerImages(attachmentTargetKey, preparingImages);
    if (questionAttachmentTarget)
      changeQuestionAttachmentPreparation(questionAttachmentTarget, acceptedImages.length);
    const preparingIds = new Set(preparingImages.map((image) => image.id));
    // Images land where the caret was when they were added, not where it is after compression.
    const pendingInsertion = imageAttachmentsGetChips
      ? composerEditorRef.current?.captureAttachmentInsertion()
      : undefined;
    // An unanswered question that closes hands its preparing images to the thread's draft.
    const movedThread = () => preparingImages.map(movedPreparingImageThread).find(Boolean);
    const preparingTargetKey = (thread: ReturnType<typeof movedThread>) =>
      thread ? composerTargetKey(thread) : attachmentTargetKey;
    // Runs at commit and again in the finally. The size check keeps an empty second run from
    // recreating a cleared question's count: `-0` is not a decrement. A send held for these
    // images is dropped when one failed or none joined the draft.
    const releasePreparingImages = (cancelSubmission: boolean) => {
      const thread = movedThread();
      const removed = removePreparingComposerImages(preparingTargetKey(thread), preparingIds, {
        cancelSubmission,
      });
      if (questionAttachmentTarget && !thread && removed.size > 0)
        changeQuestionAttachmentPreparation(questionAttachmentTarget, -removed.size);
    };
    let unrestoredImagesError: string | null = null;
    let movedImages: {
      thread: NonNullable<ReturnType<typeof movedThread>>;
      images: ComposerImageAttachment[];
    } | null = null;
    let stagedCount = 0;
    // SCIENT-FORK: claims the draft from the batch's commit until its late files have landed.
    let claimedDraft = false;
    const stageAttachments = async () => {
      const staged = await stageComposerAttachmentBatch({
        resize: readResizeImageAttachments(),
        images: preparingImages,
        files: acceptedFiles,
        isImageWanted: (id) => {
          const image = preparingImages.find((candidate) => candidate.id === id);
          return isPreparingComposerImage(
            preparingTargetKey(image ? movedPreparingImageThread(image) : undefined),
            id,
          );
        },
        readExisting: () => {
          // The thread's draft admits moved images itself and names those it has no room for.
          if (movedThread()) return [];
          const targetDraft = getComposerDraft(attachmentDraftTarget) ?? {
            images: [],
            files: [],
            persistedAttachments: [],
          };
          return [
            ...composerDraftAttachmentFacts(targetDraft),
            ...otherQuestionAttachmentKeys().flatMap((key) => {
              const draft = getComposerDraft(key);
              return draft
                ? composerDraftAttachmentFacts(draft).map((attachment) => ({
                    id: attachment.id,
                    type: attachment.type,
                    mimeType: attachment.mimeType,
                    sizeBytes: attachment.sizeBytes,
                  }))
                : [];
            }),
          ].filter((attachment) => !replacedReattachMarkerIds.has(attachment.id));
        },
        stillWanted: () =>
          acceptedImages.length === 0 ||
          !questionAttachmentTarget ||
          movedThread() !== undefined ||
          questionAttachmentTarget in useQuestionAttachmentPreparation.getState().counts,
        commit: ({ images, files, error }) => {
          const thread = movedThread();
          const draftStore = useComposerDraftStore.getState();
          let insertedAny = false;
          if (files.length > 0) {
            // SCIENT-FORK:START — files stage with the images, so joining them is not an edit either.
            const storedIds = joinPreparedImagesToDraft(() => {
              if (thread) {
                const { addedIds, committedIds } = draftStore.addFiles(thread, [...files]);
                stagedCount += committedIds.length;
                return new Set(addedIds);
              }
              const { addedIds, committedIds } = addComposerFilesToDraft([...files]);
              stagedCount += committedIds.length;
              return new Set(addedIds);
            });
            // SCIENT-FORK:END
            const storedFiles = files.filter((file) => storedIds.has(file.id));
            if (storedFiles.length > 0 && !thread) {
              // SCIENT-FORK:START — files stage with the images, so joining them is not an edit either.
              insertedAny = joinPreparedImagesToDraft(() =>
                insertAttachmentReferences(
                  storedFiles.map(fileContextReference),
                  options?.selection,
                  undefined,
                  options?.focus,
                ),
              );
              // SCIENT-FORK:END
            }
            if (options?.source?._tag === "pasted-text" && storedFiles.length > 0) {
              const attached = storedFiles[0]!;
              toastManager.add({
                type: "info",
                title: m(msg`Large paste attached as ${{ name: attached.name }}`),
                description: m(
                  msg`${{ size: formatAttachmentSize(attached.sizeBytes, m, getFormattingLocale()) }} · Use ${{ shortcut: isMacPlatform(navigator.platform) ? "⌘⇧V" : "Ctrl+Shift+V" }} to keep a large paste inline.`,
                ),
                data: { hideCopyButton: true },
              });
            }
          }
          // SCIENT-FORK:START — local paths and the read of a file matching one the draft now holds
          // finish after this commit, and the images joining the draft below release a send held
          // for them. Claim the draft first, as T3 does, so that send is refused instead of
          // leaving those files out. Only the draft as committed shows which files will be read.
          const draftFileIds = new Set(
            getComposerDraft(attachmentDraftTarget)?.files.map((file) => file.id),
          );
          if (
            !claimedDraft &&
            ((localPathFallbacks.length > 0 && insertLocalFileFallbackPaths !== undefined) ||
              (!questionAttachmentTarget &&
                acceptedFiles.some((file) => !draftFileIds.has(file.id))))
          ) {
            claimedDraft = true;
            pendingDraftWork.begin(attachmentTargetKey);
          }
          // SCIENT-FORK:END
          const nextImages: ComposerImageAttachment[] = images.map(({ id, file }) => ({
            type: "image",
            id,
            name: file.name.trim() ? file.name : "image",
            mimeType: file.type,
            sizeBytes: file.size,
            previewUrl: URL.createObjectURL(file),
            file,
          }));
          const unrestoredImageNames: string[] = [];
          const storedImageIds = joinPreparedImagesToDraft(
            () =>
              new Set(
                thread
                  ? draftStore.addImages(thread, nextImages, {
                      onCapacityExceeded: (image) => unrestoredImageNames.push(image.name),
                    })
                  : nextImages.length === 1 && nextImages[0]
                    ? addComposerImage(nextImages[0])
                    : nextImages.length > 1
                      ? addComposerImagesToDraft(nextImages)
                      : [],
              ),
          );
          // Same tick as the draft insert above, with nothing that could render in between, so
          // the strip swaps each placeholder for its ready tile under one key in one render.
          releasePreparingImages(error !== null || unrestoredImageNames.length > 0);
          if (unrestoredImageNames.length > 0) {
            unrestoredImagesError = m(
              msg`${{ names: unrestoredImageNames.join(", ") }} could not be restored: the composer is at its ${{ limit: PROVIDER_SEND_TURN_MAX_ATTACHMENTS }}-attachment limit.`,
            );
          }
          const storedImages = nextImages.filter((image) => storedImageIds.has(image.id));
          stagedCount += storedImages.length;
          for (const image of nextImages) {
            if (!storedImageIds.has(image.id)) URL.revokeObjectURL(image.previewUrl);
          }
          if (thread) {
            if (storedImages.length > 0) movedImages = { thread, images: storedImages };
          } else if (storedImages.length > 0 && imageAttachmentsGetChips) {
            insertedAny =
              joinPreparedImagesToDraft(() =>
                insertAttachmentReferences(
                  storedImages.map(imageContextReference),
                  undefined,
                  pendingInsertion,
                  options?.focus,
                ),
              ) || insertedAny;
          }
          return insertedAny;
        },
      });
      const errors = [staged.error, unrestoredImagesError].filter(
        (message): message is string => message !== null,
      );
      // The draft drops a file whose name, type and size match one it holds. Only those files are
      // read, so an edited copy is kept and a byte-for-byte repeat is still dropped. A question
      // answer keeps the drop: an option picked during the read sets its attachments aside.
      const heldFileIds = new Set(getComposerDraft(attachmentDraftTarget)?.files.map((f) => f.id));
      const repeatedFiles = acceptedFiles.filter((file) => !heldFileIds.has(file.id));
      // SCIENT-FORK:START — files too large to stage, or past the usual cap on a direct route, go
      // in as local paths once the batch lands.
      let inserted = staged.inserted;
      if (localPathFallbacks.length > 0 && insertLocalFileFallbackPaths) {
        // A failed path conversion may still stage its file. Keep send waiting through both steps.
        const stagedBefore = stagedCount;
        await pendingDraftWork.stageAttachment(attachmentTargetKey, async () => {
          const selection = inserted ? undefined : options?.selection;
          const promptBeforeInsert = promptRef.current;
          const fallbackResult = await insertLocalFileFallbackPaths(localPathFallbacks, {
            originTargetKey: attachmentTargetKey,
            ...(selection === undefined ? {} : { selection }),
            ...(options?.focus === undefined ? {} : { focus: options.focus }),
          }).catch(() => ({
            insertedCount: 0,
            failedEntries: localPathFallbacks,
            draftLeft: false,
          }));
          if (fallbackResult.insertedCount > 0) {
            inserted = true;
            stagedCount += fallbackResult.insertedCount;
          }
          // A question that was left may be answered by now, so it takes no late file.
          if (!(fallbackResult.draftLeft && questionAttachmentTarget)) {
            // A path that could not be used, such as one in another WSL distro, leaves its file to
            // upload. Slots are counted now: a path took none, and the draft may have changed.
            const uploads: ComposerFileAttachment[] = [];
            let failure: string | undefined;
            let reservedNow = countReservedAttachments();
            for (const entry of fallbackResult.failedEntries) {
              if (!entry.file) {
                failure = entry.fallbackError;
              } else if (reservedNow >= PROVIDER_SEND_TURN_MAX_ATTACHMENTS) {
                failure = attachmentLimitError;
              } else {
                reservedNow += 1;
                uploads.push(fileAttachment(entry.file));
              }
            }
            if (uploads.length > 0 && fallbackResult.draftLeft) {
              // The draft store appends the chips to this draft's own prompt. The editor shows
              // another draft, so nothing is inserted there.
              stagedCount += addComposerFilesToDraft(uploads).committedIds.length;
            } else if (uploads.length > 0) {
              const { addedIds, committedIds } = addComposerFilesToDraft(uploads);
              stagedCount += committedIds.length;
              const storedIds = new Set(addedIds);
              const storedFiles = uploads.filter((file) => storedIds.has(file.id));
              if (storedFiles.length > 0) {
                inserted =
                  insertAttachmentReferences(
                    storedFiles.map(fileContextReference),
                    // The paste-time range is stale once the prompt changed during path conversion.
                    inserted || promptRef.current !== promptBeforeInsert ? undefined : selection,
                    undefined,
                    options?.focus,
                  ) || inserted;
              }
            }
            if (failure !== undefined) errors.push(failure);
          }
          return stagedCount - stagedBefore === localPathFallbacks.length;
        });
      }
      // SCIENT-FORK:END
      // SCIENT-FORK:START — the batch drops a file matching a held one by name, type and size;
      // read those bytes so an edited copy is kept and only a true repeat is dropped.
      if (repeatedFiles.length > 0 && !questionAttachmentTarget) {
        await pendingDraftWork.stageAttachment(attachmentTargetKey, async () => {
          let storedAll = true;
          for (const file of repeatedFiles) {
            // Another paste can add a match during a read, so read until none is left unread.
            const compared = new Set<string>();
            const nextHeld = () =>
              getComposerDraft(attachmentDraftTarget)?.files.find(
                (held) =>
                  !compared.has(held.id) &&
                  composerFileDedupKey(held) === composerFileDedupKey(file),
              );
            let held = nextHeld();
            let drop = held === undefined;
            while (held && !drop) {
              compared.add(held.id);
              drop =
                !held.file ||
                !file.file ||
                (await composerFilesHaveSameBytes(held.file, file.file));
              held = nextHeld();
            }
            if (drop) continue;
            // Another paste may have taken the last slot during the read.
            const { addedIds, committedIds } = addComposerFilesToDraft([file], {
              allowDuplicates: true,
            });
            stagedCount += committedIds.length;
            if (addedIds.length === 0) {
              errors.push(attachmentLimitError);
              storedAll = false;
              continue;
            }
            inserted =
              insertAttachmentReferences(
                [fileContextReference(file)],
                undefined,
                undefined,
                options?.focus,
              ) || inserted;
          }
          return storedAll;
        });
      }
      // SCIENT-FORK:END
      if (errors.length > 0) setThreadError(threadId, errors.join("\n"));
      if (movedImages) {
        // Only a mounted composer re-serializes images, so save the moved ones for a reload.
        const { thread, images } = movedImages;
        const serialized = await serializeComposerImages(images, []);
        await useComposerDraftStore
          .getState()
          .appendPersistedAttachments(thread, images, serialized);
      }
      return { inserted, staged: stagedCount };
    };
    return await stageAttachments().finally(() => {
      pendingInsertion?.dispose();
      releasePreparingImages(true);
      if (claimedDraft) pendingDraftWork.end(attachmentTargetKey);
    });
  };

  const addComposerAttachments = async (
    files: File[],
    options?: Parameters<typeof stageComposerAttachments>[1],
  ): Promise<boolean> => (await stageComposerAttachments(files, options)).inserted;

  const removeComposerImage = (imageId: string) => {
    if (
      removePreparingComposerImages(attachmentTargetKey, new Set([imageId]), {
        cancelSubmission: true,
      }).size > 0
    ) {
      // Its compression finishes in the background and is dropped.
      if (questionAttachmentTarget)
        changeQuestionAttachmentPreparation(questionAttachmentTarget, -1);
      return;
    }
    const image = composerImagesRef.current.find((candidate) => candidate.id === imageId);
    const referenced = collectInlineContextIds(promptRef.current).includes(
      image ? imageContextReference(image).contextId : "",
    );
    if (!referenced) {
      removeComposerImageFromDraft(imageId);
      return;
    }
    const confirmation = requestConfirmDialog(
      image?.name != null
        ? m(
            msg`Remove ${{ name: image.name }} from the message?
It is referenced in your text; removing it also removes every reference.`,
          )
        : m(
            msg(
              "Remove this image from the message?\nIt is referenced in your text; removing it also removes every reference.",
            ),
          ),
      { variant: "destructive" },
    );
    if (!confirmation) {
      removeComposerImageFromDraft(imageId);
      return;
    }
    void confirmation.then((confirmed) => {
      if (!confirmed) return;
      removeComposerImageFromDraft(imageId);
      composerEditorRef.current?.focus();
    });
  };

  const foldPastedText = (
    plainText: string,
    bypassAutoAttachment: boolean,
    selectionOverride?: { start: number; end: number },
  ): boolean => {
    if (isLiteralPendingAnswer) return false;
    const questionCanAttach =
      pendingUserInputs.length === 0 ||
      (supportsQuestionAttachments &&
        activePendingProgress?.activeQuestion?.allowCustomAnswer !== false &&
        !activePendingIsResponding);
    const hasAttachmentSlot = countReservedAttachments() < PROVIDER_SEND_TURN_MAX_ATTACHMENTS;
    const selection = selectionOverride ?? composerEditorRef.current?.readSelectionRange();
    const wouldExceedInputLimit = wouldTextPasteExceedLimit({
      valueLength: promptRef.current.length,
      selection: selection ?? { start: 0, end: 0 },
      textLength: plainText.length,
      maxLength: PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
    });
    const shouldFold =
      pastedTextDisposition({
        text: plainText,
        bypassAutoAttachment,
        wouldExceedInputLimit,
        canAttach: true,
      }) === "attachment";
    if (!shouldFold) {
      return false;
    }

    const canStageAttachment =
      Boolean(activeThreadId) &&
      !isRevertingCheckpointRef.current &&
      questionCanAttach &&
      hasAttachmentSlot;
    if (!canStageAttachment || fileStagingLimit === null) {
      if (!wouldExceedInputLimit) {
        return false;
      }
      toastManager.add({
        type: "error",
        title: m(msg("Pasted text is too large for this message")),
        description: m(msg("Remove some text or an attachment, then paste again.")),
        data: { hideCopyButton: true },
      });
      return true;
    }

    // The store, unlike composerFilesRef, already holds a paste folded earlier in this tick.
    const draftFiles = getComposerDraft(attachmentDraftTarget)?.files ?? [];
    const foldedFileName = nextPastedTextFileName([
      ...(existingAttachmentNames ?? []),
      ...draftFiles.map((file) => file.name),
    ]);
    const foldedFile = new File([plainText], foldedFileName, {
      type: "text/plain;charset=utf-8",
    });
    if (foldedFile.size > fileStagingLimit) {
      if (!wouldExceedInputLimit) return false;
      toastManager.add({
        type: "error",
        title: m(msg("Pasted text is too large to attach")),
        description: m(msg("Reduce the clipboard contents or save a smaller excerpt as a file.")),
        data: { hideCopyButton: true },
      });
      return true;
    }

    void addComposerAttachments([foldedFile], {
      source: { _tag: "pasted-text" },
      ...(selection ? { selection } : {}),
    });
    return true;
  };

  return {
    addComposerAttachments,
    stageComposerAttachments,
    removeComposerImage,
    foldPastedText,
  };
}
