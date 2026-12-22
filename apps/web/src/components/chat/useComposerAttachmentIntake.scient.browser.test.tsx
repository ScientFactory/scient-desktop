import { useEffect, useRef } from "react";
import {
  EnvironmentId,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts";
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
import {
  getPreparingComposerImages,
  holdComposerSend,
  removePreparingComposerImages,
} from "./preparingComposerImages";
import { useComposerAttachmentIntake } from "./useComposerAttachmentIntake";
import { useComposerContextImport } from "./useComposerContextImport";

const compression = vi.hoisted(() => ({ prepare: vi.fn() }));
vi.mock("../../lib/imageCompression", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/imageCompression")>()),
  prepareImageForAttachment: compression.prepare,
}));
vi.mock("../../hooks/showThreadUndoNotice", () => ({ showThreadUndoNotice: vi.fn() }));

type IntakeInput = Parameters<typeof useComposerAttachmentIntake>[0];
type Intake = ReturnType<typeof useComposerAttachmentIntake>;
type HarnessInput = Omit<IntakeInput, "countReservedAttachments"> &
  Partial<Pick<IntakeInput, "countReservedAttachments">>;

const noLinkedEnvironments = new Map<EnvironmentId, string>();
const noContextRecords = new Map();

/** The intake with the composer's own reserved-slot count, unless a test replaces it. */
function Harness({ input, ready }: { input: HarnessInput; ready: (value: Intake) => void }) {
  const pendingThreadImportsRef = useRef(new Map<string, number>());
  const { countReservedAttachments } = useComposerContextImport({
    environmentId: input.environmentId,
    linkedEnvironments: noLinkedEnvironments,
    activeThread: undefined,
    activeThreadId: input.activeThreadId,
    composerDraftTarget: input.attachmentDraftTarget,
    attachmentDraftTarget: input.attachmentDraftTarget,
    attachmentTargetKey: input.attachmentTargetKey,
    questionAttachmentTarget: input.questionAttachmentTarget as DraftId | null,
    pendingUserInputs: input.pendingUserInputs,
    composerContextRecords: noContextRecords,
    composerImages: [],
    pendingThreadImportsRef,
    addComposerFilesToDraft: input.addComposerFilesToDraft,
  });
  const intake = useComposerAttachmentIntake({ countReservedAttachments, ...input });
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
async function renderIntake(target: ComposerThreadTarget, overrides: Partial<HarnessInput> = {}) {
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
        indirectUploadRoute: null,
        promptRef: { current: "" },
        composerImagesRef: { current: [] },
        composerFilesRef: { current: [] },
        composerEditorRef: { current: null },
        isRevertingCheckpointRef: { current: false },
        setThreadError,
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
    Array.from({ length: PROVIDER_SEND_TURN_MAX_ATTACHMENTS }, (_, index) =>
      notes("x", `held-${index}.txt`),
    ),
  );
  // The composer's count misses one attachment, so only the draft's own limit turns the image
  // away, and nothing edits the draft while the send waits.
  await using fixture = await renderIntake(target, {
    countReservedAttachments: () => PROVIDER_SEND_TURN_MAX_ATTACHMENTS - 1,
  });
  const compressing = Promise.withResolvers<void>();
  compression.prepare.mockReset().mockImplementation(async (file: File) => {
    await compressing.promise;
    return passThrough(file);
  });

  let adding!: Promise<boolean>;
  await act(() => {
    adding = fixture.intake.addComposerAttachments([png("figure.png", 10)]);
  });
  expect(getPreparingComposerImages(target)).toHaveLength(1);
  const held = holdComposerSend(target);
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

it("refuses an image with a held image's name, type and size whole, with its PDF", async () => {
  const target = DraftId.make("scient-intake-ambiguous-repeat");
  fillDraftImages(target, 8);
  await using fixture = await renderIntake(target);
  compression.prepare.mockReset().mockImplementation(passThrough);

  // Same name, type and size as a held image, but other bytes: only reading them would tell.
  const lookalike = new File([new Uint8Array(10 * MiB).fill(1)], "held-0.png", {
    type: "image/png",
  });
  await act(() => fixture.intake.addComposerAttachments([lookalike, pdf()]));

  expect(compression.prepare).not.toHaveBeenCalled();
  expect(fixture.draft()?.files).toEqual([]);
  expect(fixture.draft()?.images).toHaveLength(8);
  expect(fixture.setThreadError).toHaveBeenLastCalledWith(
    threadId,
    expect.stringContaining("80 MiB"),
  );
});

it("takes no slot for a file the intake inserts as a local path", async () => {
  const target = DraftId.make("scient-intake-local-path");
  fillDraftFiles(
    target,
    Array.from({ length: PROVIDER_SEND_TURN_MAX_ATTACHMENTS }, (_, index) =>
      notes("x", `held-${index}.txt`),
    ),
  );
  const insertLocalFileFallbackPaths = vi.fn(
    async (entries: ReadonlyArray<{ readonly path: string }>) => ({
      insertedCount: entries.length,
      failedEntries: [],
      draftLeft: false,
    }),
  );
  await using fixture = await renderIntake(target, {
    // A direct route stages up to 2 GiB, but a file past 50 MiB is inserted as its path.
    fileStagingLimit: 2 * 1024 * MiB,
    createLocalFileFallbackPathResolver: () => (file) => `/data/${file.name}`,
    insertLocalFileFallbackPaths,
  });

  const archive = new File([new Uint8Array(60 * MiB)], "archive.zip", { type: "application/zip" });
  await act(() => fixture.intake.addComposerAttachments([archive]));

  expect(insertLocalFileFallbackPaths).toHaveBeenCalledWith(
    [expect.objectContaining({ path: "/data/archive.zip" })],
    expect.anything(),
  );
  expect(fixture.setThreadError).not.toHaveBeenCalledWith(
    threadId,
    expect.stringContaining("files per message"),
  );
});

it("lets a file that restores a needs-reattach marker take the marker's slot", async () => {
  const target = DraftId.make("scient-intake-reattach");
  fillDraftFiles(
    target,
    Array.from({ length: PROVIDER_SEND_TURN_MAX_ATTACHMENTS - 1 }, (_, index) =>
      notes("x", `held-${index}.txt`),
    ),
  );
  useComposerDraftStore.getState().addFiles(target, [
    {
      type: "file",
      id: "marker",
      name: "paper.pdf",
      mimeType: "application/pdf",
      sizeBytes: 3,
      file: null,
    },
  ]);
  // The intake finds markers through the composer's ref to the draft's files.
  const composerFilesRef = {
    current: useComposerDraftStore.getState().getComposerDraft(target)!.files,
  };
  await using fixture = await renderIntake(target, { composerFilesRef });

  await act(() => fixture.intake.addComposerAttachments([pdf(), notes("y", "extra.txt")]));
  expect(fixture.setThreadError).toHaveBeenLastCalledWith(
    threadId,
    expect.stringContaining(`${PROVIDER_SEND_TURN_MAX_ATTACHMENTS} files per message`),
  );
  await act(() => fixture.intake.addComposerAttachments([pdf()]));
  const draft = fixture.draft();
  expect(draft?.files).toHaveLength(PROVIDER_SEND_TURN_MAX_ATTACHMENTS);
  expect(draft?.files.find((file) => file.name === "paper.pdf")?.file).not.toBeNull();
});

it("adds a non-vision image format as a file, outside the image total", async () => {
  const target = DraftId.make("scient-intake-tiff");
  fillDraftImages(target, 8);
  await using fixture = await renderIntake(target);
  compression.prepare.mockReset().mockImplementation(passThrough);

  const tiff = new File([new Uint8Array(20 * MiB)], "scan.tiff", { type: "image/tiff" });
  await act(() => fixture.intake.addComposerAttachments([tiff]));

  expect(fixture.draft()?.files.map((file) => file.name)).toEqual(["scan.tiff"]);
  expect(compression.prepare).not.toHaveBeenCalled();
});

it("leaves a source too large to compress to the intake's own message", async () => {
  const target = DraftId.make("scient-intake-too-large-source");
  fillDraftImages(target, 8);
  await using fixture = await renderIntake(target);
  compression.prepare.mockReset().mockImplementation(passThrough);

  await act(() => fixture.intake.addComposerAttachments([png("huge.png", 51 * MiB), pdf()]));

  expect(fixture.setThreadError).toHaveBeenLastCalledWith(
    threadId,
    expect.stringContaining("too large to attach, even after compression"),
  );
  expect(fixture.draft()?.files.map((file) => file.name)).toEqual(["paper.pdf"]);
});

it("counts a prepared image at its compressed size, after refusing a paste at its estimate", async () => {
  const target = DraftId.make("scient-intake-compressed-size");
  fillDraftImages(target, 7);
  await using fixture = await renderIntake(target);
  const compressing = Promise.withResolvers<void>();
  compression.prepare.mockReset().mockImplementation(async (file: File) => {
    await compressing.promise;
    return file.name === "large.png"
      ? {
          ok: true as const,
          file: new File([new Uint8Array(MiB)], "large.jpg", { type: "image/jpeg" }),
          recompressed: true,
        }
      : passThrough(file);
  });

  let first!: Promise<boolean>;
  await act(() => {
    first = fixture.intake.addComposerAttachments([png("large.png", 11 * MiB)]);
  });
  // While it prepares it counts at the 10 MiB it may compress to, so 9 MiB more does not fit.
  await act(() => fixture.intake.addComposerAttachments([png("next.png", 9 * MiB)]));
  expect(fixture.setThreadError).toHaveBeenLastCalledWith(
    threadId,
    expect.stringContaining("80 MiB"),
  );
  await act(async () => {
    compressing.resolve();
    await first;
  });

  // Prepared, it counts at its real 1 MiB, so the same paste now fits.
  await act(() => fixture.intake.addComposerAttachments([png("next.png", 9 * MiB)]));
  expect(
    fixture
      .draft()
      ?.images.map((image) => image.sizeBytes)
      .slice(-2),
  ).toEqual([MiB, 9 * MiB]);
});

it.each([
  ["the PDF first", () => [pdf(), notes("", "empty.txt")]],
  ["the empty file first", () => [notes("", "empty.txt"), pdf()]],
] as const)(
  "takes the last slot's PDF whatever the order of an empty file pasted with it (%s)",
  async (_order, paste) => {
    const target = DraftId.make("scient-intake-ineligible-file");
    fillDraftFiles(
      target,
      Array.from({ length: PROVIDER_SEND_TURN_MAX_ATTACHMENTS - 1 }, (_, index) =>
        notes("x", `held-${index}.txt`),
      ),
    );
    await using fixture = await renderIntake(target);

    await act(() => fixture.intake.addComposerAttachments([...paste()]));

    const files = fixture.draft()?.files ?? [];
    expect(files).toHaveLength(PROVIDER_SEND_TURN_MAX_ATTACHMENTS);
    expect(files.at(-1)?.name).toBe("paper.pdf");
  },
);
