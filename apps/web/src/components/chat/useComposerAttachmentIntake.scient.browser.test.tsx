import { useEffect } from "react";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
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

/** The composer's send gate: refused while draft work is pending, else held for its images. */
async function sendDraftFiles(target: DraftId) {
  if (pendingDraftWork.has(target)) return "refused";
  const held = holdComposerSend(target);
  if (held && (await held).status === "cancelled") return "cancelled";
  const files = useComposerDraftStore.getState().getComposerDraft(target)?.files ?? [];
  return (await Promise.all(files.map((file) => file.file?.text()))).join(",");
}

// Scient commits a pasted batch's images and files together, then reads the bytes of a file
// whose name, type and size match one the draft holds. A send pressed while the batch's image
// prepares must not go out with the draft as it was before that read keeps the edited file.
it("does not send without an edited file pasted with an image that is still preparing", async () => {
  const target = DraftId.make("intake-edited-file-with-image");
  const store = useComposerDraftStore.getState();
  using _draft = { [Symbol.dispose]: () => store.clearComposerContent(target) };
  const notes = (text: string) => new File([text], "notes.txt", { type: "text/plain" });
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
  const compressed = Promise.withResolvers<void>();
  compression.prepare.mockReset().mockImplementation(async (file: File) => {
    await compressed.promise;
    return { ok: true as const, file, recompressed: false as const };
  });
  const addImages = (images: ComposerImageAttachment[]) => store.addImages(target, images);
  let intake!: Intake;
  await using _screen = await render(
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
        addComposerImage: (image) => addImages([image]),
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

  const image = new File([new Uint8Array(100)], "image.png", { type: "image/png" });
  const staging = intake.addComposerAttachments([image, notes("xyz")]);
  await vi.waitFor(() => expect(getPreparingComposerImages(target)).toHaveLength(1));
  const sent = sendDraftFiles(target);
  compressed.resolve();
  await staging;

  // Refused while the file is read, or sent with it; never sent with the old file alone.
  expect(["refused", "abc,xyz"]).toContain(await sent);
  const files = useComposerDraftStore.getState().getComposerDraft(target)?.files ?? [];
  expect(await Promise.all(files.map((file) => file.file?.text()))).toEqual(["abc", "xyz"]);
  expect(pendingDraftWork.has(target)).toBe(false);
});
