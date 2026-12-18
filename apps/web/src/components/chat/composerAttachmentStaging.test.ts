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

function pasteError(
  images: ReadonlyArray<File>,
  options: { scope?: ComposerAttachmentLimitScope; overCapacity?: boolean } = {},
) {
  return composerPasteLimitError(
    options.scope ?? scope(),
    { images, overCapacity: options.overCapacity ?? false },
    mSource,
  );
}

describe("composer attachment limits", () => {
  beforeEach(() => {
    useComposerDraftStore.setState({ draftsByThreadKey: {} });
    useComposerDraftStore.getState().setPrompt(draftId, "Keep this draft");
  });
  afterEach(() => cancelPreparingComposerImages(draftId));

  it("refuses for the count only when the intake ran out of slots", () => {
    expect(pasteError([], { overCapacity: true })).toContain(
      `${PROVIDER_SEND_TURN_MAX_ATTACHMENTS} files`,
    );
    // A draft already past the image total still takes a paste with no images.
    addDraftImages(
      draftId,
      Array.from({ length: 9 }, (_, index) => image(index)),
    );
    expect(pasteError([])).toBeNull();
  });

  it("takes eight 10 MiB images and refuses a ninth", () => {
    const eight = Array.from({ length: 8 }, (_, index) => image(index));
    expect(pasteError(eight)).toBeNull();
    addDraftImages(draftId, eight);
    expect(pasteError([image(8)])).toContain("80 MiB");
  });

  it("refuses a nine-image paste", () => {
    expect(pasteError(Array.from({ length: 9 }, (_, index) => image(index)))).toContain("80 MiB");
  });

  it("counts an image with a held image's name, type and size as new: its bytes are unread", () => {
    const images = Array.from({ length: 8 }, (_, index) => image(index));
    addDraftImages(draftId, images);
    expect(pasteError([new File([images[0]!], images[0]!.name, { type: "image/png" })])).toContain(
      "80 MiB",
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

  it("counts an oversized image at the 10 MiB it compresses to, not its raw size", () => {
    const large = (index: number) => image(index, 30 * MiB);
    expect(pasteError(Array.from({ length: 8 }, (_, index) => large(index)))).toBeNull();
    expect(pasteError(Array.from({ length: 9 }, (_, index) => large(index)))).toContain("80 MiB");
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
    expect(pasteError([image(8)], { scope: questionScope })).toContain("80 MiB");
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
