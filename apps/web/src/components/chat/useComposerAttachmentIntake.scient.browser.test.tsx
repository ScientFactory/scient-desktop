import { useEffect } from "react";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { act, render } from "../../../test/render";
import {
  type ComposerImageAttachment,
  DraftId,
  useComposerDraftStore,
} from "../../composerDraftStore";
import { pendingDraftWork } from "./pendingDraftWork";
import { getPreparingComposerImages, holdComposerSend } from "./preparingComposerImages";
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

/**
 * The composer's send path: refused while draft work is pending, else held for its images, then
 * checked again for work their batch claimed before releasing them.
 */
async function sendDraftFiles(target: DraftId) {
  if (pendingDraftWork.has(target)) return "refused";
  const held = holdComposerSend(target);
  if (held && (await held).status === "cancelled") return "cancelled";
  if (pendingDraftWork.has(target)) return "refused";
  const files = useComposerDraftStore.getState().getComposerDraft(target)?.files ?? [];
  return (await Promise.all(files.map((file) => file.file?.text()))).join(",");
}

/** Whether pending work claimed the draft when the batch's images joined it, releasing a held send. */
function claimWhenImagesJoin(target: DraftId) {
  let claimed: boolean | null = null;
  const stop = useComposerDraftStore.subscribe((state) => {
    if (claimed === null && (state.getComposerDraft(target)?.images.length ?? 0) > 0) {
      claimed = pendingDraftWork.has(target);
    }
  });
  return () => {
    stop();
    return claimed;
  };
}

const notes = (text: string) => new File([text], "notes.txt", { type: "text/plain" });
const image = () => new File([new Uint8Array(100)], "image.png", { type: "image/png" });
const draftFileTexts = (target: DraftId) =>
  Promise.all(
    (useComposerDraftStore.getState().getComposerDraft(target)?.files ?? []).map((file) =>
      file.file?.text(),
    ),
  );

/** Renders the intake for `target` with image preparation held until `release`. */
async function renderIntake(target: DraftId) {
  const store = useComposerDraftStore.getState();
  const compressed = Promise.withResolvers<void>();
  compression.prepare.mockReset().mockImplementation(async (file: File) => {
    await compressed.promise;
    return { ok: true as const, file, recompressed: false as const };
  });
  const addImages = (images: ComposerImageAttachment[]) => store.addImages(target, images);
  let intake!: Intake;
  const screen = await render(
    <Harness
      input={{
        environmentId: EnvironmentId.make("environment-local"),
        activeThreadId: ThreadId.make("thread"),
        activePendingProgress: null,
        activePendingIsResponding: false,
        pendingUserInputs: [],
        supportsQuestionAttachments: false,
        isLiteralPendingAnswer: false,
        projectSelectionRequired: false,
        questionAttachmentTarget: null,
        attachmentTargetKey: target,
        attachmentDraftTarget: target,
        fileStagingLimit: 1024 * 1024,
        promptRef: { current: "" },
        composerImagesRef: { current: [] },
        composerFilesRef: { current: [] },
        composerEditorRef: { current: null },
        isRevertingCheckpointRef: { current: false },
        setThreadError: () => {},
        countReservedAttachments: () => 1,
        addComposerImage: (added) => addImages([added]),
        addComposerImagesToDraft: addImages,
        addComposerFilesToDraft: (files, options) => store.addFiles(target, files, options),
        removeComposerImageFromDraft: () => {},
        insertAttachmentReferences: () => false,
      }}
      ready={(value) => {
        intake = value;
      }}
    />,
  );
  return { screen, intake, release: () => compressed.resolve() };
}

// Scient commits a pasted batch's images and files together, then reads the bytes of a file
// whose name, type and size match one the draft holds. A send pressed while the batch's image
// prepares must not go out with the draft as it was before that read keeps the edited file.
it("does not send without an edited file pasted with an image that is still preparing", async () => {
  const target = DraftId.make("intake-edited-file-with-image");
  const store = useComposerDraftStore.getState();
  using _draft = { [Symbol.dispose]: () => store.clearComposerContent(target) };
  store.addFiles(target, [
    {
      type: "file",
      id: "held-notes",
      name: "notes.txt",
      mimeType: "text/plain",
      sizeBytes: 3,
      file: notes("abc"),
    },
  ]);
  const { screen, intake, release } = await renderIntake(target);
  await using _screen = screen;

  const staging = intake.addComposerAttachments([image(), notes("xyz")]);
  await vi.waitFor(() => expect(getPreparingComposerImages(target)).toHaveLength(1));
  const sent = sendDraftFiles(target);
  const claimed = claimWhenImagesJoin(target);
  release();
  await staging;
  expect(claimed()).toBe(true);

  // Refused while the file is read, or sent with it; never sent with the old file alone.
  expect(["refused", "abc,xyz"]).toContain(await sent);
  expect(await draftFileTexts(target)).toEqual(["abc", "xyz"]);
  expect(pendingDraftWork.has(target)).toBe(false);
});

// The match can come from a paste that lands while the image prepares, after the first paste
// looked at the draft.
it("does not send without a file whose match arrived while its image was preparing", async () => {
  const target = DraftId.make("intake-overlapping-paste");
  const store = useComposerDraftStore.getState();
  using _draft = { [Symbol.dispose]: () => store.clearComposerContent(target) };
  const { screen, intake, release } = await renderIntake(target);
  await using _screen = screen;

  const first = intake.addComposerAttachments([image(), notes("xyz")]);
  await vi.waitFor(() => expect(getPreparingComposerImages(target)).toHaveLength(1));
  await act(() => intake.addComposerAttachments([notes("abc")]));
  expect(await draftFileTexts(target)).toEqual(["abc"]);
  const sent = sendDraftFiles(target);
  const claimed = claimWhenImagesJoin(target);
  release();
  await first;
  expect(claimed()).toBe(true);

  expect(["refused", "abc,xyz"]).toContain(await sent);
  expect(await draftFileTexts(target)).toEqual(["abc", "xyz"]);
  expect(pendingDraftWork.has(target)).toBe(false);
});
