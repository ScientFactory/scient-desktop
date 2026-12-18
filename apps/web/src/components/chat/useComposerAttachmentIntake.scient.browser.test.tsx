import { useEffect } from "react";
import { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { makeThreadRequestsResolvedAnnouncer } from "@t3tools/client-runtime/state/thread-requests";
import { expect, it, vi } from "vite-plus/test";
import { act, render } from "../../../test/render";
import {
  type ComposerThreadTarget,
  DraftId,
  composerTargetKey,
  useComposerDraftStore,
} from "../../composerDraftStore";
import { questionAttachmentDraftId } from "../../questionAttachments";
import { countComparedFileSlots } from "./composerAttachmentStaging";
import {
  getPreparingComposerImages,
  holdComposerSend,
  removePreparingComposerImages,
} from "./preparingComposerImages";
import { useComposerAttachmentIntake } from "./useComposerAttachmentIntake";

const compression = vi.hoisted(() => ({ prepare: vi.fn() }));
vi.mock("../../lib/imageCompression", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/imageCompression")>()),
  prepareImageForAttachment: compression.prepare,
}));
vi.mock("../../hooks/showThreadUndoNotice", () => ({ showThreadUndoNotice: vi.fn() }));

type IntakeInput = Parameters<typeof useComposerAttachmentIntake>[0];
type Intake = ReturnType<typeof useComposerAttachmentIntake>;

function Harness({ input, ready }: { input: IntakeInput; ready: (value: Intake) => void }) {
  const intake = useComposerAttachmentIntake(input);
  useEffect(() => ready(intake));
  return null;
}

const MiB = 1024 * 1024;
const environmentId = EnvironmentId.make("environment-scient-intake");
const threadId = ThreadId.make("thread");
const png = (name: string, bytes: number) =>
  new File([new Uint8Array(bytes)], name, { type: "image/png" });
const pdf = () => new File(["pdf"], "paper.pdf", { type: "application/pdf" });
const passThrough = async (file: File) => ({ ok: true as const, file, recompressed: false });

/** The intake over one draft, with the composer's draft callbacks bound to the store. */
async function renderIntake(target: ComposerThreadTarget, overrides: Partial<IntakeInput> = {}) {
  const store = useComposerDraftStore.getState();
  const targetKey = composerTargetKey(target);
  const setThreadError = vi.fn();
  let intake!: Intake;
  const screen = await render(
    <Harness
      input={{
        environmentId,
        activeThreadId: threadId,
        activePendingProgress: null,
        activePendingIsResponding: false,
        pendingUserInputs: [],
        supportsQuestionAttachments: true,
        isLiteralPendingAnswer: false,
        projectSelectionRequired: false,
        questionAttachmentTarget: null,
        attachmentTargetKey: targetKey,
        attachmentDraftTarget: target,
        fileStagingLimit: 100 * MiB,
        promptRef: { current: "" },
        composerImagesRef: { current: [] },
        composerFilesRef: { current: [] },
        composerEditorRef: { current: null },
        isRevertingCheckpointRef: { current: false },
        setThreadError,
        countReservedAttachments: () => {
          const draft = store.getComposerDraft(target);
          return (
            (draft?.images.length ?? 0) +
            (draft?.files.length ?? 0) +
            getPreparingComposerImages(targetKey).length +
            countComparedFileSlots(targetKey)
          );
        },
        addComposerImage: (image) => store.addImages(target, [image]),
        addComposerImagesToDraft: (images) => store.addImages(target, images),
        addComposerFilesToDraft: (files, options) => store.addFiles(target, files, options),
        removeComposerImageFromDraft: (id) => store.removeImage(target, id),
        insertAttachmentReferences: () => false,
        ...overrides,
      }}
      ready={(value) => {
        intake = value;
      }}
    />,
  );
  return {
    get intake() {
      return intake;
    },
    setThreadError,
    draft: () => store.getComposerDraft(target),
    [Symbol.asyncDispose]: async () => {
      store.clearComposerContent(target);
      await screen[Symbol.asyncDispose]();
    },
  };
}

function fillDraftImages(target: ComposerThreadTarget, count: number) {
  useComposerDraftStore.getState().addImages(
    target,
    Array.from({ length: count }, (_, index) => {
      const file = png(`held-${index}.png`, 10 * MiB);
      return {
        type: "image" as const,
        id: file.name,
        name: file.name,
        mimeType: file.type,
        sizeBytes: file.size,
        previewUrl: `blob:${file.name}`,
        file,
      };
    }),
  );
}

it("refuses a paste past 80 MiB whole: nothing is converted or added", async () => {
  const target = DraftId.make("scient-intake-refused-paste");
  fillDraftImages(target, 8);
  await using fixture = await renderIntake(target);
  compression.prepare.mockReset().mockImplementation(passThrough);

  await act(() => fixture.intake.addComposerAttachments([png("one-more.png", MiB), pdf()]));

  expect(compression.prepare).not.toHaveBeenCalled();
  expect(fixture.draft()?.files).toEqual([]);
  expect(fixture.draft()?.images).toHaveLength(8);
  expect(getPreparingComposerImages(target)).toEqual([]);
  expect(fixture.setThreadError).toHaveBeenLastCalledWith(
    threadId,
    expect.stringContaining("80 MiB"),
  );
});

it("keeps two pastes made while images prepare from exceeding 80 MiB together", async () => {
  const target = DraftId.make("scient-intake-overlapping-pastes");
  fillDraftImages(target, 7);
  await using fixture = await renderIntake(target);
  const release = Promise.withResolvers<void>();
  compression.prepare.mockReset().mockImplementation(async (file: File) => {
    await release.promise;
    return passThrough(file);
  });

  let first!: Promise<boolean>;
  await act(() => {
    first = fixture.intake.addComposerAttachments([png("first.png", 10 * MiB)]);
  });
  // The first image still prepares; it counts, so the second paste does not fit.
  await act(() => fixture.intake.addComposerAttachments([png("second.png", MiB), pdf()]));
  expect(fixture.setThreadError).toHaveBeenLastCalledWith(
    threadId,
    expect.stringContaining("80 MiB"),
  );
  expect(fixture.draft()?.files).toEqual([]);

  await act(async () => {
    release.resolve();
    await first;
  });
  const images = fixture.draft()?.images ?? [];
  expect(images.map((image) => image.name)).toContain("first.png");
  expect(images.reduce((total, image) => total + image.sizeBytes, 0)).toBe(80 * MiB);
});

it("refuses alone an image that grows past the limit in conversion, keeping the rest", async () => {
  const target = DraftId.make("scient-intake-grown-image");
  fillDraftImages(target, 7);
  await using fixture = await renderIntake(target);
  compression.prepare.mockReset().mockImplementation(async (file: File) =>
    file.name === "portrait.heic"
      ? {
          ok: true as const,
          file: new File([new Uint8Array(8 * MiB)], "portrait.jpg", { type: "image/jpeg" }),
          recompressed: true,
        }
      : passThrough(file),
  );

  const heic = new File([new Uint8Array(5 * MiB)], "portrait.heic", { type: "image/heic" });
  await act(() =>
    fixture.intake.addComposerAttachments([heic, png("diagram.png", 5 * MiB), pdf()]),
  );

  expect(fixture.draft()?.images.map((image) => image.name)).toContain("diagram.png");
  expect(fixture.draft()?.images.map((image) => image.name)).not.toContain("portrait.jpg");
  expect(fixture.draft()?.files.map((file) => file.name)).toEqual(["paper.pdf"]);
  expect(getPreparingComposerImages(target)).toEqual([]);
  expect(fixture.setThreadError).toHaveBeenLastCalledWith(
    threadId,
    expect.stringMatching(/portrait\.jpg.*80 MiB/),
  );
});

it("moves a closed question's file to the message even after its preparing image is removed", async () => {
  const requestId = RuntimeRequestId.make("question");
  const question = questionAttachmentDraftId(environmentId, threadId, requestId, "files");
  const thread = scopeThreadRef(environmentId, threadId);
  await using fixture = await renderIntake(question, { questionAttachmentTarget: question });
  using _thread = {
    [Symbol.dispose]: () => useComposerDraftStore.getState().clearComposerContent(thread),
  };
  const release = Promise.withResolvers<void>();
  compression.prepare.mockReset().mockImplementation(async (file: File) => {
    await release.promise;
    return passThrough(file);
  });

  let attaching!: Promise<boolean>;
  await act(() => {
    attaching = fixture.intake.addComposerAttachments([png("figure.png", 10), pdf()]);
  });
  // The question closes unanswered while its image prepares; then the image is removed.
  makeThreadRequestsResolvedAnnouncer(
    environmentId,
    threadId,
  )([{ id: requestId, status: "cancelled" }]);
  const threadKey = scopedThreadKey(thread);
  const moved = getPreparingComposerImages(threadKey).map((image) => image.id);
  expect(moved).toHaveLength(1);
  removePreparingComposerImages(threadKey, new Set(moved), { cancelSubmission: true });
  await act(async () => {
    release.resolve();
    await attaching;
  });

  const threadDraft = useComposerDraftStore.getState().getComposerDraft(thread);
  expect(threadDraft?.files.map((file) => file.name)).toEqual(["paper.pdf"]);
  expect(threadDraft?.images ?? []).toEqual([]);
});

const notes = (text: string, name = "notes.txt") => new File([text], name, { type: "text/plain" });

function fillDraftFiles(target: ComposerThreadTarget, files: ReadonlyArray<File>) {
  useComposerDraftStore.getState().addFiles(
    target,
    files.map((file, index) => ({
      type: "file" as const,
      id: `held-file-${file.name}-${index}`,
      name: file.name,
      mimeType: file.type,
      sizeBytes: file.size,
      file,
    })),
  );
}

/** A file whose bytes are read only once `gate` resolves, to hold a byte comparison open. */
function slowFile(text: string, name: string, gate: Promise<void>) {
  return new (class extends File {
    override slice(...args: Parameters<File["slice"]>) {
      const part = super.slice(...args);
      return Object.assign(part, {
        arrayBuffer: async () => {
          await gate;
          return Blob.prototype.arrayBuffer.call(part);
        },
      });
    }
  })([text], name, { type: "text/plain" });
}

it("keeps a compared file's slot, so another paste cannot push out a preparing image", async () => {
  const target = DraftId.make("scient-intake-compared-slot");
  fillDraftFiles(target, [
    notes("abc"),
    ...Array.from({ length: 97 }, (_, index) => notes("x", `other-${index}.txt`)),
  ]);
  await using fixture = await renderIntake(target);
  const compressing = Promise.withResolvers<void>();
  compression.prepare.mockReset().mockImplementation(async (file: File) => {
    await compressing.promise;
    return passThrough(file);
  });
  const reading = Promise.withResolvers<void>();

  let first!: Promise<boolean>;
  await act(() => {
    first = fixture.intake.addComposerAttachments([
      png("figure.png", 10),
      // Same name, type and size as the held notes, so its bytes are compared.
      slowFile("xyz", "notes.txt", reading.promise),
    ]);
  });
  await act(() => fixture.intake.addComposerAttachments([pdf()]));
  expect(fixture.draft()?.files.map((file) => file.name)).not.toContain("paper.pdf");

  await act(async () => {
    reading.resolve();
    compressing.resolve();
    await first;
  });
  const draft = fixture.draft();
  expect(draft?.images.map((image) => image.name)).toEqual(["figure.png"]);
  expect(draft?.files).toHaveLength(99);
});

it("reports an image the full draft turns away and cancels the send waiting for it", async () => {
  const target = DraftId.make("scient-intake-turned-away");
  fillDraftFiles(
    target,
    Array.from({ length: 99 }, (_, index) => notes("x", `held-${index}.txt`)),
  );
  await using fixture = await renderIntake(target);
  const compressing = Promise.withResolvers<void>();
  compression.prepare.mockReset().mockImplementation(async (file: File) => {
    await compressing.promise;
    return passThrough(file);
  });

  let adding!: Promise<boolean>;
  await act(() => {
    adding = fixture.intake.addComposerAttachments([png("figure.png", 10)]);
  });
  const held = holdComposerSend(target);
  // Something outside the paste, such as an imported thread, takes the last slot meanwhile.
  fillDraftFiles(target, [notes("late", "late.txt")]);
  await act(async () => {
    compressing.resolve();
    await adding;
  });

  expect(fixture.draft()?.images ?? []).toEqual([]);
  expect(await held).toEqual({ status: "cancelled" });
  expect(fixture.setThreadError).toHaveBeenLastCalledWith(
    threadId,
    expect.stringContaining("100 files per message"),
  );
});
