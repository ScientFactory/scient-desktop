/* oxlint-disable t3code/no-mock-soup-in-tests -- the microphone and the engine are the only fakes. */
import "~/index.css";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";

vi.mock("~/scient/voice/voiceRecorder", () => import("~/scient/voice/dictationTestKit"));
vi.mock("~/scient/voice/useDictationSetup", () => import("~/scient/voice/dictationTestKit"));

import {
  passDoubleClick,
  resetTestDictation,
  testTranscriber,
  testDictation,
} from "~/scient/voice/dictationTestKit";
import { resetVoiceRecordingForTests } from "~/scient/voice/voiceRecording";
import { AssistantCitationCommentEditor } from "./AssistantCitationCommentEditor";

const save = page.getByRole("button", { name: "Save", exact: true });

async function openEditor(comment = "Check") {
  resetTestDictation();
  const onSubmit = vi.fn((_comment: string) => true);
  const onCancel = vi.fn();
  const screen = await render(
    <AssistantCitationCommentEditor
      citation={{ environmentId: EnvironmentId.make("local"), comment }}
      mode="edit"
      onSubmit={onSubmit}
      onCancel={onCancel}
    />,
  );
  await page.getByRole("button", { name: "Dictate citation comment" }).click();
  await expect
    .element(page.getByRole("button", { name: "Transcribe and insert (Enter)" }))
    .toBeVisible();
  passDoubleClick();
  return {
    onSubmit,
    onCancel,
    [Symbol.asyncDispose]: async () => {
      await screen.unmount();
      resetVoiceRecordingForTests();
    },
  };
}

it("keeps the waveform beside the recording controls as the comment changes", async () => {
  await using _view = await openEditor("");
  const field = page.getByRole("textbox");
  for (const text of ["", "Check", ""]) {
    await userEvent.fill(field, text);
    const meters = document.querySelectorAll("[data-scient-voice-waveform]");
    expect(meters).toHaveLength(1);
    expect(meters[0]!.closest("[data-scient-voice-surface]")).not.toBeNull();
  }
});

it("saves a quote's comment with the words being dictated when Save is pressed", async () => {
  await using view = await openEditor();
  await expect.element(page.getByRole("button", { name: "Cancel", exact: true })).toBeVisible();
  await save.click();
  await vi.waitFor(() => expect(view.onSubmit).toHaveBeenCalledOnce());
  expect(view.onSubmit.mock.calls[0]![0]).toBe("Check dictated words");
});

it("saves nothing when the transcription fails, or Enter ends the dictation", async () => {
  await using view = await openEditor();
  testTranscriber.transcribe.mockRejectedValueOnce(new Error("The engine stopped."));
  testDictation.signedIn = false;
  await userEvent.fill(page.getByRole("textbox"), "Checking");
  await expect
    .element(page.getByRole("button", { name: "Transcribe and insert (Enter)" }))
    .toBeVisible();
  await save.click();
  const retry = page.getByRole("button", { name: "Retry" });
  await expect.element(retry).toBeDisabled();
  testDictation.signedIn = true;
  await userEvent.fill(page.getByRole("textbox"), "Check");
  await retry.click();
  await expect.element(page.getByRole("textbox")).toHaveValue("Check dictated words");
  await page.getByRole("button", { name: "Dictate citation comment" }).click();
  await expect
    .element(page.getByRole("button", { name: "Transcribe and insert (Enter)" }))
    .toBeVisible();
  passDoubleClick();
  await page.getByRole("textbox").click();
  await userEvent.keyboard("{Enter}");
  await expect
    .element(page.getByRole("textbox"))
    .toHaveValue("Check dictated words dictated words");
  expect(view.onSubmit).not.toHaveBeenCalled();
});
