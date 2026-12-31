/* oxlint-disable t3code/no-mock-soup-in-tests -- the microphone and the engine are the only fakes. */
import "~/index.css";
import { createRef } from "react";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";

vi.mock(import("~/env"), async (original) => ({ ...(await original()), isElectron: true }));
vi.mock("./voiceRecorder", () => import("./dictationTestKit"));
vi.mock("./useDictationSetup", () => import("./dictationTestKit"));

import { PullRequestReviewForm } from "~/components/pullRequest/PullRequestReviewForm";
import { DiffCommentAnnotation } from "~/components/diffs/DiffCommentAnnotation";
import {
  passDoubleClick,
  resetTestDictation,
  testMicrophone,
  testTranscriber,
} from "./dictationTestKit";
import {
  cancelVoiceRecording,
  readVoiceRecording,
  resetVoiceRecordingForTests,
} from "./voiceRecording";

const mic = page.getByRole("button", { name: "Dictate a voice message" });
const insert = page.getByRole("button", { name: "Transcribe and insert (Enter)" });
const field = page.getByRole("textbox");
const comment = page.getByRole("button", { name: "Comment", exact: true });

async function record() {
  await mic.click();
  await expect.element(insert).toBeVisible();
  passDoubleClick();
}

/** Whether the microphone's levels are drawn inside the text field rather than beside it. */
function levelsInField(): boolean {
  const box = field.element().getBoundingClientRect();
  const levels = document.querySelector("[data-scient-voice-waveform]")!.getBoundingClientRect();
  return levels.top >= box.top - 1 && levels.bottom <= box.bottom + 1;
}

async function openComment(initial = "") {
  resetTestDictation();
  const onComment = vi.fn();
  const screen = await render(
    <DiffCommentAnnotation
      environmentId={EnvironmentId.make("comment")}
      ownerKey="comment"
      kind="draft"
      rangeLabel="3"
      text=""
      onCancel={() => {}}
      onComment={onComment}
    />,
  );
  if (initial) await userEvent.fill(field, initial);
  return {
    onComment,
    [Symbol.asyncDispose]: async () => {
      await screen.unmount();
      resetVoiceRecordingForTests();
    },
  };
}

it("dictates into a review comment without posting it, while typing goes on", async () => {
  await using view = await openComment();
  await record();
  // An empty comment has room for the levels; beside text they move to the control's row.
  expect(levelsInField()).toBe(true);
  await userEvent.fill(field, "Rename");
  await vi.waitFor(() => expect(levelsInField()).toBe(false));
  await field.click();
  await userEvent.keyboard("{Enter}");
  await expect.element(field).toHaveValue("Rename dictated words");
  expect(view.onComment).not.toHaveBeenCalled();
});

it("posts once the words arrive when Comment is pressed while recording", async () => {
  await using view = await openComment("Rename");
  await record();
  await comment.click();
  await vi.waitFor(() => expect(view.onComment).toHaveBeenCalledOnce());
  expect(view.onComment).toHaveBeenCalledWith("Rename dictated words");
});

it.each(["failure", "cancel"])("never posts after a %s", async (how) => {
  await using view = await openComment("Rename");
  testTranscriber.transcribe.mockImplementationOnce(async () => {
    if (how === "failure") throw new Error("It failed.");
    return await new Promise<never>(() => {});
  });
  await record();
  await comment.click();
  if (how === "cancel") await page.getByRole("button", { name: "Cancel transcription" }).click();
  else await expect.element(page.getByRole("button", { name: "Retry" })).toBeVisible();
  // Nor does a later dictation post for the one that ended.
  if (how === "failure") await page.getByRole("button", { name: "Retry" }).click();
  else {
    await record();
    await insert.click();
  }
  await expect.element(field).toHaveValue("Rename dictated words");
  expect(view.onComment).not.toHaveBeenCalled();
});

it("discards on Escape and leaves the comment open", async () => {
  await using view = await openComment("Rename");
  await record();
  await field.click();
  await userEvent.keyboard("{Escape}");
  await expect.element(mic).toBeVisible();
  expect(readVoiceRecording()).toBeNull();
  await expect.element(field).toHaveValue("Rename");
  expect(testTranscriber.transcribe).not.toHaveBeenCalled();
  expect(view.onComment).not.toHaveBeenCalled();
});

it("does not open a second microphone", async () => {
  await using _view = await openComment();
  const { claimVoiceRecording } = await import("./voiceRecording");
  let other: string | null = null;
  await act(async () => {
    other = claimVoiceRecording({
      ownerKey: "draft:elsewhere",
      config: { origin: null, local: null } as never,
      transcriber: testTranscriber,
      engineClass: "chatgpt",
      measure: undefined,
      liveText: false,
    });
  });
  await expect.element(mic).toBeDisabled();
  await act(async () => void (await cancelVoiceRecording(other!)));
  await expect.element(mic).toBeEnabled();
  expect(testMicrophone.start).not.toHaveBeenCalled();
});

it("keeps the dictated summary without posting a superseded approval", async () => {
  resetTestDictation();
  const pending = vi.fn();
  const delayed = Promise.withResolvers<{ text: string }>();
  testTranscriber.transcribe.mockReturnValueOnce(delayed.promise);
  await using _screen = await render(
    <PullRequestReviewForm
      environmentId={EnvironmentId.make("local")}
      active
      reference={{ projectId: ProjectId.make("project"), repository: "org/repo", number: 123 }}
      headSha="abc"
      completionScope={null}
      verdicts={["approve", "request-changes"]}
      approvalAdvisory={false}
      requestChangesSummaryRequired={false}
      textareaRef={createRef<HTMLTextAreaElement>()}
      pending={false}
      onPendingChange={pending}
      onSubmitted={vi.fn()}
      onRefused={vi.fn()}
    />,
  );
  await record();
  await page.getByRole("button", { name: "Submit review" }).click();
  await vi.waitFor(() => expect(testTranscriber.transcribe).toHaveBeenCalledOnce());
  const verdict = page.getByRole("combobox", { name: "Review verdict" });
  await expect.element(verdict).toHaveTextContent("Approve");
  await verdict.click();
  await page.getByRole("option", { name: "Request changes" }).click();
  delayed.resolve({ text: "Check the last paragraph" });
  await expect.element(field).toHaveValue("Check the last paragraph");
  await expect.element(verdict).toHaveTextContent("Request changes");
  expect(pending).not.toHaveBeenCalled();
});
