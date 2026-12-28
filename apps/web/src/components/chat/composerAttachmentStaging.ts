import { msg } from "gt-react";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  getProviderAttachmentLimitError,
  isProviderSendTurnSupportedImageMimeType,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
} from "@t3tools/contracts/chatAttachment";

import {
  type ComposerImageAttachment,
  type ComposerThreadDraftState,
  type ComposerThreadTarget,
  composerTargetKey,
  useComposerDraftStore,
} from "../../composerDraftStore";
import type { MessageResolver } from "../../i18n/messages";
import { questionAttachmentDraftId } from "../../questionAttachments";
import type { PendingUserInput } from "../../session-logic";
import { composerImageDedupKey } from "./composerAttachmentFiles";
import { getPreparingComposerImages } from "./preparingComposerImages";

/**
 * Scient refuses a paste whole before it lands when the message could not be sent: more than
 * 100 attachments, or more than 80 MiB of images. The draft and the other questions of the same
 * request share those limits, and images still preparing count at their estimate.
 */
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
function preparingComposerImageBytes(file: Pick<File, "size">): number {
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

/**
 * Checks a paste once the intake has sorted it and before any of it is added. `overCapacity` is
 * the intake's own count: a path or a restored marker takes no new slot. Every accepted image
 * counts as new, since only its bytes, read later, show whether the draft holds it.
 */
export function composerPasteLimitError(
  scope: ComposerAttachmentLimitScope,
  paste: { readonly images: ReadonlyArray<File>; readonly overCapacity: boolean },
  m: MessageResolver,
): string | null {
  if (paste.overCapacity)
    return m(
      msg`You can attach up to ${{ max: PROVIDER_SEND_TURN_MAX_ATTACHMENTS }} files per message.`,
    );
  if (paste.images.length === 0) return null;
  let total = reservedImageBytes(limitTargets(scope));
  for (const image of paste.images) total += preparingComposerImageBytes(image);
  return imageTotalFits(total)
    ? null
    : m(
        msg("Images can total up to 80 MiB per message. Use smaller images or send fewer at once."),
      );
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
