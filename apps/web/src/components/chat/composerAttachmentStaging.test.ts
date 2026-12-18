import { mSource } from "gt-react";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import {
  EnvironmentId,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts";

import {
  type ComposerFileAttachment,
  type ComposerThreadTarget,
  DraftId,
  useComposerDraftStore,
} from "../../composerDraftStore";
import { questionAttachmentDraftId } from "../../questionAttachments";
import type { PendingUserInput } from "../../session-logic";
import {
  type ComposerAttachmentLimitScope,
  composerAttachmentLimit,
  composerPasteLimitError,
  refuseComposerImagesPastLimit,
} from "./composerAttachmentStaging";
import {
  addPreparingComposerImages,
  cancelPreparingComposerImages,
  removePreparingComposerImages,
} from "./preparingComposerImages";

const MiB = 1024 * 1024;
const draftId = DraftId.make("aggregate-attachment-preflight");
const image = (index: number, bytes = 10 * MiB, type = "image/png") =>
  new File([new Uint8Array(bytes)], `photo-${index}.${type.split("/")[1]}`, { type });
const pdf = (name = "paper.pdf") => new File(["pdf"], name, { type: "application/pdf" });
const scope = (
  overrides: Partial<ComposerAttachmentLimitScope> = {},
): ComposerAttachmentLimitScope => ({
  environmentId: EnvironmentId.make("environment-limits"),
  activeThreadId: ThreadId.make("thread-limits"),
  pendingUserInputs: [],
  questionAttachmentTarget: null,
  attachmentDraftTarget: draftId,
  ...overrides,
});

function addDraftImages(target: ComposerThreadTarget, files: ReadonlyArray<File>) {
  useComposerDraftStore.getState().addImages(
    target,
    files.map((file) => ({
      type: "image",
      id: file.name,
      name: file.name,
      mimeType: file.type,
      sizeBytes: file.size,
      previewUrl: `blob:${file.name}`,
      file,
    })),
  );
}

function draftCount(target: ComposerThreadTarget = draftId) {
  const draft = useComposerDraftStore.getState().getComposerDraft(target);
  return (draft?.images.length ?? 0) + (draft?.files.length ?? 0);
}

function pasteError(
  files: ReadonlyArray<File>,
  options: { scope?: ComposerAttachmentLimitScope; reservedCount?: number } = {},
) {
  return composerPasteLimitError(
    options.scope ?? scope(),
    {
      files,
      reservedCount: options.reservedCount ?? draftCount(),
      fileStagingLimit: 100 * MiB,
    },
    mSource,
  );
}

describe("composer attachment limits", () => {
  beforeEach(() => {
    useComposerDraftStore.setState({ draftsByThreadKey: {} });
    useComposerDraftStore.getState().setPrompt(draftId, "Keep this draft");
  });
  afterEach(() => cancelPreparingComposerImages(draftId));

  it("refuses a paste only when it adds attachments or image bytes past a limit", () => {
    const limit = (input: Partial<Parameters<typeof composerAttachmentLimit>[0]>) =>
      composerAttachmentLimit({
        reservedCount: 0,
        reservedImageBytes: 0,
        addedCount: 0,
        addedImageBytes: 0,
        ...input,
      });
    expect(limit({ reservedCount: 99, addedCount: 1 })).toBeNull();
    expect(limit({ reservedCount: 99, addedCount: 2 })).toBe("attachments");
    expect(limit({ reservedImageBytes: 70 * MiB, addedImageBytes: 10 * MiB })).toBeNull();
    expect(limit({ reservedImageBytes: 70 * MiB, addedImageBytes: 10 * MiB + 1 })).toBe(
      "image-bytes",
    );
    // A draft already past a limit still takes what adds nothing to it.
    expect(limit({ reservedCount: 120, reservedImageBytes: 90 * MiB })).toBeNull();
    expect(limit({ reservedImageBytes: 90 * MiB, addedCount: 1 })).toBeNull();
  });

  it("takes eight 10 MiB images and refuses a ninth", () => {
    const eight = Array.from({ length: 8 }, (_, index) => image(index));
    expect(pasteError(eight)).toBeNull();
    addDraftImages(draftId, eight);
    expect(pasteError([image(8)])).toContain("80 MiB");
  });

  it("refuses a nine-image paste whole, with its other files", () => {
    expect(pasteError([...Array.from({ length: 9 }, (_, index) => image(index)), pdf()])).toContain(
      "80 MiB",
    );
  });

  it("does not count an image the draft already holds, so a repeat at the limit is not refused", () => {
    const images = Array.from({ length: 8 }, (_, index) => image(index));
    addDraftImages(draftId, images);
    expect(pasteError([new File([images[0]!], images[0]!.name, { type: "image/png" })])).toBeNull();
  });

  it("lets a file that restores a needs-reattach marker take the marker's slot", () => {
    const store = useComposerDraftStore.getState();
    store.addFiles(draftId, [
      ...Array.from({ length: PROVIDER_SEND_TURN_MAX_ATTACHMENTS - 1 }, (_, index) => ({
        type: "file" as const,
        id: `notes-${index}`,
        name: `notes-${index}.txt`,
        mimeType: "text/plain",
        sizeBytes: 1,
        file: new File(["a"], `notes-${index}.txt`, { type: "text/plain" }),
      })),
      {
        type: "file",
        id: "reattach",
        name: "paper.pdf",
        mimeType: "application/pdf",
        sizeBytes: 3,
        file: null,
      },
    ]);
    expect(draftCount()).toBe(PROVIDER_SEND_TURN_MAX_ATTACHMENTS);
    expect(pasteError([pdf()])).toBeNull();
    expect(pasteError([pdf(), pdf("other.pdf")])).toContain(
      `${PROVIDER_SEND_TURN_MAX_ATTACHMENTS} files`,
    );
  });

  it("counts a retained image file, and a live image once with its saved copy", () => {
    const images = Array.from({ length: 7 }, (_, index) => image(index));
    addDraftImages(draftId, images);
    const store = useComposerDraftStore.getState();
    const draft = store.getComposerDraft(draftId)!;
    // A recovered draft holds serialized and live copies of the same images.
    useComposerDraftStore.setState((state) => ({
      draftsByThreadKey: {
        ...state.draftsByThreadKey,
        [draftId]: {
          ...draft,
          persistedAttachments: draft.images.map((item) => ({
            id: item.id,
            name: item.name,
            mimeType: item.mimeType,
            sizeBytes: item.sizeBytes,
            dataUrl: "data:image/png;base64,",
          })),
        },
      },
    }));
    expect(pasteError([image(7)])).toBeNull();
    const retained: ComposerFileAttachment = {
      type: "file",
      id: "queued-photo",
      name: "queued.png",
      mimeType: "image/png",
      sizeBytes: 10 * MiB,
      file: null,
      uploadedAttachmentId: "pending-queued-photo",
    };
    store.addFiles(draftId, [retained]);
    expect(pasteError([image(7)])).toContain("80 MiB");
  });

  it("counts a non-vision image format as a file, not toward the image total", () => {
    addDraftImages(
      draftId,
      Array.from({ length: 8 }, (_, index) => image(index)),
    );
    const tiff = new File([new Uint8Array(20 * MiB)], "scan.tiff", { type: "image/tiff" });
    expect(pasteError([tiff])).toBeNull();
    expect(pasteError([tiff], { reservedCount: PROVIDER_SEND_TURN_MAX_ATTACHMENTS })).toContain(
      `${PROVIDER_SEND_TURN_MAX_ATTACHMENTS} files`,
    );
  });

  it("counts an oversized image at the 10 MiB it compresses to, not its raw size", () => {
    const large = (index: number) => image(index, 30 * MiB);
    expect(pasteError(Array.from({ length: 8 }, (_, index) => large(index)))).toBeNull();
    expect(pasteError(Array.from({ length: 9 }, (_, index) => large(index)))).toContain("80 MiB");
  });

  it("leaves a source too large to compress to the intake's own message", () => {
    addDraftImages(
      draftId,
      Array.from({ length: 8 }, (_, index) => image(index)),
    );
    expect(pasteError([image(8, 51 * MiB)])).toBeNull();
  });

  it("counts images another paste is still preparing, until they are removed", () => {
    addDraftImages(
      draftId,
      Array.from({ length: 7 }, (_, index) => image(index)),
    );
    addPreparingComposerImages(draftId, [
      { id: "preparing", name: "large.png", file: image(7, 11 * MiB), hidden: false },
    ]);
    expect(pasteError([image(8)])).toContain("80 MiB");
    removePreparingComposerImages(draftId, new Set(["preparing"]));
    expect(pasteError([image(8)])).toBeNull();
  });

  it("shares the limits with the other questions of the request", () => {
    const environmentId = EnvironmentId.make("environment-questions");
    const threadId = ThreadId.make("thread-questions");
    const requestId = RuntimeRequestId.make("request");
    const first = questionAttachmentDraftId(environmentId, threadId, requestId, "first");
    const second = questionAttachmentDraftId(environmentId, threadId, requestId, "second");
    const request: PendingUserInput = {
      requestId,
      createdAt: "2026-12-18T00:00:00.000Z",
      responseCapability: "live",
      dismissible: true,
      questions: (["first", "second"] as const).map((id) => ({
        id,
        header: id,
        question: `The ${id} question`,
        options: [],
        multiSelect: false,
      })),
    };
    addDraftImages(
      first,
      Array.from({ length: 8 }, (_, index) => image(index)),
    );
    const questionScope = scope({
      environmentId,
      activeThreadId: threadId,
      pendingUserInputs: [request],
      questionAttachmentTarget: second,
      attachmentDraftTarget: second,
    });
    expect(pasteError([image(8)], { scope: questionScope, reservedCount: 8 })).toContain("80 MiB");
  });

  it("refuses alone a prepared image that grew past what was left, admitting the rest", () => {
    addDraftImages(
      draftId,
      Array.from({ length: 7 }, (_, index) => image(index)),
    );
    const kept = { id: "kept", source: image(7, 5 * MiB), file: image(7, 5 * MiB) };
    // A HEIC conversion can come out larger than its source.
    const grown = {
      id: "grown",
      source: image(8, 5 * MiB, "image/heic"),
      file: image(8, 8 * MiB, "image/jpeg"),
    };
    const refused = refuseComposerImagesPastLimit(
      scope(),
      { preparingIds: new Set(["grown", "kept"]), images: [grown, kept] },
      mSource,
    );
    expect([...refused.keys()]).toEqual(["grown"]);
    expect(refused.get("grown")).toMatch(/photo-8\.jpeg.*80 MiB/);
  });
});
