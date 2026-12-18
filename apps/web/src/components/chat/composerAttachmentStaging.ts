import { msg } from "gt-react";
import {
  type EnvironmentId,
  getProviderAttachmentLimitError,
  isProviderSendTurnSupportedImageMimeType,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  type ThreadId,
} from "@t3tools/contracts";

import {
  type ComposerImageAttachment,
  type ComposerThreadDraftState,
  type ComposerThreadTarget,
  composerFileMatchesReattachMarker,
  composerFileNeedsReattach,
  composerTargetKey,
  useComposerDraftStore,
} from "../../composerDraftStore";
import type { MessageResolver } from "../../i18n/messages";
import { MAX_COMPRESSIBLE_SOURCE_BYTES } from "../../lib/imageCompression";
import { questionAttachmentDraftId } from "../../questionAttachments";
import type { PendingUserInput } from "../../session-logic";
import {
  classifyComposerAttachmentFile,
  composerFileAttachmentMimeType,
  composerImageDedupKey,
  composerImageSourceKey,
  normalizeComposerImageFileMimeType,
} from "./composerAttachmentFiles";
import { getPreparingComposerImages } from "./preparingComposerImages";

/**
 * Scient warns before a paste lands when the message could not be sent: more than 100
 * attachments, or more than 80 MiB of images. The draft and the other questions of the same
 * request share those limits, and images still preparing count at their estimate.
 */
export type ComposerAttachmentLimit = "attachments" | "image-bytes";

/** The message's attachments and image bytes, with what the paste would add. */
export function composerAttachmentLimit(input: {
  readonly reservedCount: number;
  readonly reservedImageBytes: number;
  readonly addedCount: number;
  readonly addedImageBytes: number;
}): ComposerAttachmentLimit | null {
  if (
    input.addedCount > 0 &&
    input.reservedCount + input.addedCount > PROVIDER_SEND_TURN_MAX_ATTACHMENTS
  )
    return "attachments";
  if (
    input.addedImageBytes > 0 &&
    !imageTotalFits(input.reservedImageBytes + input.addedImageBytes)
  )
    return "image-bytes";
  return null;
}

// The contract keeps its 80 MiB total private, so ask it about one image of that size.
function imageTotalFits(bytes: number): boolean {
  return (
    getProviderAttachmentLimitError([
      { type: "image", mimeType: "image/png", sizeBytes: bytes },
    ]) === undefined
  );
}

/**
 * Bytes an image counts while it prepares. Compression keeps every image within the per-image
 * cap and passes a smaller one through, so only a HEIC conversion or a re-encode can grow past it.
 */
export function preparingComposerImageBytes(file: Pick<File, "size">): number {
  return Math.min(file.size, PROVIDER_SEND_TURN_MAX_IMAGE_BYTES);
}

export interface ComposerAttachmentLimitScope {
  readonly environmentId: EnvironmentId;
  readonly activeThreadId: ThreadId | null;
  readonly pendingUserInputs: ReadonlyArray<PendingUserInput>;
  readonly questionAttachmentTarget: ComposerThreadTarget | null;
  readonly attachmentDraftTarget: ComposerThreadTarget;
}

/** The draft taking the paste and, for a question, the other questions answered with it. */
function limitTargets(scope: ComposerAttachmentLimitScope): ReadonlyArray<ComposerThreadTarget> {
  const request = scope.pendingUserInputs[0];
  const { activeThreadId, questionAttachmentTarget } = scope;
  if (!questionAttachmentTarget || !request || !activeThreadId)
    return [scope.attachmentDraftTarget];
  const siblings = request.questions
    .map((question) =>
      questionAttachmentDraftId(
        scope.environmentId,
        activeThreadId,
        request.requestId,
        question.id,
      ),
    )
    .filter((key) => key !== questionAttachmentTarget);
  return [scope.attachmentDraftTarget, ...siblings];
}

/** A live image and its serialized copy share an id: they are one attachment. */
function draftImageBytes(draft: ComposerThreadDraftState | null): number {
  if (!draft) return 0;
  const images = new Map<string, number>(
    draft.persistedAttachments.map(({ id, sizeBytes }) => [id, sizeBytes] as const),
  );
  for (const image of draft.images) images.set(image.id, image.sizeBytes);
  let total = 0;
  for (const bytes of images.values()) total += bytes;
  // A file keeps an image's type when it was retained, such as a queued message's photo.
  for (const file of draft.files)
    if (isProviderSendTurnSupportedImageMimeType(file.mimeType)) total += file.sizeBytes;
  return total;
}

function reservedImageBytes(
  targets: ReadonlyArray<ComposerThreadTarget>,
  skipPreparingIds: ReadonlySet<string> = new Set(),
): number {
  const store = useComposerDraftStore.getState();
  let total = 0;
  for (const target of targets) {
    total += draftImageBytes(store.getComposerDraft(target));
    for (const image of getPreparingComposerImages(composerTargetKey(target))) {
      if (!skipPreparingIds.has(image.id)) total += preparingComposerImageBytes(image.file);
    }
  }
  return total;
}

function limitMessage(limit: ComposerAttachmentLimit, m: MessageResolver): string {
  return limit === "attachments"
    ? m(msg`You can attach up to ${{ max: PROVIDER_SEND_TURN_MAX_ATTACHMENTS }} files per message.`)
    : m(
        msg("Images can total up to 80 MiB per message. Use smaller images or send fewer at once."),
      );
}

/**
 * Checks a paste before any of it is added, counting only what the intake takes. A non-vision
 * image is a file, a file restoring a needs-reattach marker takes its slot, and an image the
 * draft already holds adds no bytes. Returns the message to show when the paste does not fit.
 */
export function composerPasteLimitError(
  scope: ComposerAttachmentLimitScope,
  paste: {
    readonly files: ReadonlyArray<File>;
    readonly reservedCount: number;
    readonly fileStagingLimit: number | null;
  },
  m: MessageResolver,
): string | null {
  const targets = limitTargets(scope);
  const store = useComposerDraftStore.getState();
  const draft = store.getComposerDraft(scope.attachmentDraftTarget);
  const markers = (draft?.files ?? []).filter(composerFileNeedsReattach);
  const knownImages = new Set(
    [
      ...(draft?.images ?? []),
      ...getPreparingComposerImages(composerTargetKey(scope.attachmentDraftTarget)),
    ].map((image) => composerImageSourceKey(image.file)),
  );
  let addedCount = 0;
  let addedImageBytes = 0;
  for (const file of paste.files) {
    if (classifyComposerAttachmentFile(file) === "image") {
      if (file.size === 0 || file.size > MAX_COMPRESSIBLE_SOURCE_BYTES) continue;
      addedCount += 1;
      const sourceKey = composerImageSourceKey(normalizeComposerImageFileMimeType(file));
      if (knownImages.has(sourceKey)) continue;
      knownImages.add(sourceKey);
      addedImageBytes += preparingComposerImageBytes(file);
      continue;
    }
    if (paste.fileStagingLimit === null || file.size <= 0 || file.size > paste.fileStagingLimit)
      continue;
    const marker = markers.findIndex((candidate) =>
      composerFileMatchesReattachMarker(candidate, {
        name: file.name.trim() ? file.name : "file",
        mimeType: composerFileAttachmentMimeType(file),
        sizeBytes: file.size,
      }),
    );
    if (marker !== -1) {
      markers.splice(marker, 1);
      continue;
    }
    addedCount += 1;
  }
  const limit = composerAttachmentLimit({
    reservedCount: paste.reservedCount,
    reservedImageBytes: addedImageBytes > 0 ? reservedImageBytes(targets) : 0,
    addedCount,
    addedImageBytes,
  });
  return limit === null ? null : limitMessage(limit, m);
}

/**
 * Prepared images join the draft only while the message's images still fit. The paste was checked
 * at its estimate; an image that came out larger (a HEIC conversion), or that meets images added
 * meanwhile, is refused alone. Images within their estimate are admitted first. Returns a message
 * per refused image id.
 */
export function refuseComposerImagesPastLimit(
  scope: ComposerAttachmentLimitScope,
  batch: {
    /** The draft the images join, when not the scope's own (a closed question's thread). */
    readonly joinTarget?: ComposerThreadTarget | undefined;
    /** Every image of this paste, so none counts twice while it still prepares. */
    readonly preparingIds: ReadonlySet<string>;
    readonly images: ReadonlyArray<{
      readonly id: string;
      readonly source: File;
      readonly file: File;
    }>;
  },
  m: MessageResolver,
): ReadonlyMap<string, string> {
  const targets = batch.joinTarget ? [batch.joinTarget] : limitTargets(scope);
  const joinDraft = useComposerDraftStore
    .getState()
    .getComposerDraft(batch.joinTarget ?? scope.attachmentDraftTarget);
  // The draft drops a byte-for-byte repeat, so it adds nothing.
  const heldImages = new Set((joinDraft?.images ?? []).map(composerImageDedupKey));
  const candidates = batch.images
    .map((image) => ({
      ...image,
      grew: image.file.size > preparingComposerImageBytes(image.source),
    }))
    .toSorted((a, b) => Number(a.grew) - Number(b.grew));
  let total = reservedImageBytes(targets, batch.preparingIds);
  const refused = new Map<string, string>();
  for (const image of candidates) {
    const name = image.file.name.trim() ? image.file.name : "image";
    const key = composerImageDedupKey({
      name,
      mimeType: image.file.type,
      sizeBytes: image.file.size,
      file: image.file,
    });
    if (heldImages.has(key)) continue;
    if (imageTotalFits(total + image.file.size)) {
      total += image.file.size;
      heldImages.add(key);
      continue;
    }
    refused.set(
      image.id,
      m(
        msg`'${{ name }}' was not added: images can total up to 80 MiB per message. Use smaller images or send fewer at once.`,
      ),
    );
  }
  return refused;
}

// Per draft, the pasted files still being compared byte for byte with a held file of the same name.
const comparedFileSlots = new Map<string, number>();

/** Slots held by files still being compared, so another paste cannot take them meanwhile. */
export function countComparedFileSlots(targetKey: string): number {
  return comparedFileSlots.get(targetKey) ?? 0;
}

/** Holds a slot per compared file until it is added or dropped; disposing frees what is left. */
export function reserveComparedFileSlots(targetKey: string, count: number) {
  let held = count;
  const release = (slots: number) => {
    const freed = Math.min(slots, held);
    held -= freed;
    const left = countComparedFileSlots(targetKey) - freed;
    if (left > 0) comparedFileSlots.set(targetKey, left);
    else comparedFileSlots.delete(targetKey);
  };
  comparedFileSlots.set(targetKey, countComparedFileSlots(targetKey) + count);
  return { releaseOne: () => release(1), [Symbol.dispose]: () => release(held) };
}

/** Whether the draft turned away a prepared image that it does not already hold: it was full. */
export function composerImagesTurnedAway(
  draft: Pick<ComposerThreadDraftState, "images"> | null,
  images: ReadonlyArray<ComposerImageAttachment>,
  storedIds: ReadonlySet<string>,
): boolean {
  const held = new Set((draft?.images ?? []).map(composerImageDedupKey));
  return images.some(
    (image) => !storedIds.has(image.id) && !held.has(composerImageDedupKey(image)),
  );
}
