import { act, render, type Screen } from "../../../test/render";

import { describe, expect, it, vi } from "vite-plus/test";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ReactNode } from "react";

// The editor's dictation comes from T3's text-field speech hook; this stand-in plays a recording
// that lands while the user presses Enter.
vi.mock("~/speech/useTextFieldSpeech", async () => {
  const { useState } = await import("react");
  type Input = { text: string; onTextChange: (text: string) => void };
  type Speech = ReturnType<typeof useTextFieldSpeech>;
  const TRANSCRIPT = "Dictated context";
  function useTextFieldSpeech(input: Input) {
    const [pending, setPending] = useState(false);
    const [queued] = useState<Array<(text: string) => void>>(() => []);
    return {
      ownerKey: "citation",
      state: { phase: pending ? "transcribing" : "idle", error: null, errorAction: null },
      setup: { open: false },
      blocksSubmission: pending,
      freezesEditor: false,
      preparing: false,
      draftHadText: false,
      cancel: () => setPending(false),
      submitAfterDictation: (settle: (text: string) => void) => {
        if (pending) queued.push(settle);
        else settle(input.text);
      },
      dictate: () => input.onTextChange(TRANSCRIPT),
      begin: () => setPending(true),
      finish: () => {
        input.onTextChange(TRANSCRIPT);
        setPending(false);
        for (const settle of queued.splice(0)) settle(TRANSCRIPT);
      },
    };
  }
  return {
    useTextFieldSpeech,
    TextFieldDictationCover: ({ children }: { children: ReactNode }) => children,
    TextFieldSpeechControls: ({ speech }: { speech: Speech }) => (
      <>
        <button type="button" aria-label="Dictate citation comment" onClick={speech.dictate} />
        <button type="button" onClick={speech.begin}>
          Begin voice processing
        </button>
        <button type="button" onClick={speech.finish}>
          Finish voice processing
        </button>
      </>
    ),
  };
});

import { AssistantCitationCommentEditor } from "./AssistantCitationCommentEditor";

const onSubmit = vi.fn(() => true);
const onSubmitAndSend = vi.fn(() => true);
const onDraftChange = vi.fn();

function renderEditor(withSubmitAndSend = false) {
  vi.clearAllMocks();
  return render(
    <AssistantCitationCommentEditor
      citation={{ environmentId: EnvironmentId.make("local") }}
      mode="create"
      onSubmit={onSubmit}
      {...(withSubmitAndSend ? { onSubmitAndSend } : {})}
      onCancel={() => {}}
      onDraftChange={onDraftChange}
    />,
    // The editor submits through callbacks without navigating.
    { router: false },
  );
}

async function click(screen: Screen, label: string) {
  const button = [...screen.container.querySelectorAll("button")].find(
    (item) => item.textContent?.trim() === label,
  );
  expect(button, label).toBeDefined();
  await act(() => button!.click());
}

async function pressEnter(screen: Screen, options: KeyboardEventInit = {}) {
  const textarea = screen.container.querySelector<HTMLTextAreaElement>("textarea");
  expect(textarea).not.toBeNull();
  await act(() =>
    textarea!.dispatchEvent(
      new KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        key: "Enter",
        ...options,
      }),
    ),
  );
}

describe("assistant citation comment actions", () => {
  it("inserts voice text into the optional comment without submitting it", async () => {
    await using screen = await renderEditor();
    const microphone = screen.container.querySelector<HTMLButtonElement>(
      '[aria-label="Dictate citation comment"]',
    );
    expect(microphone).not.toBeNull();
    await act(() => microphone!.click());

    expect(screen.container.querySelector<HTMLTextAreaElement>("textarea")?.value).toBe(
      "Dictated context",
    );
    expect(onDraftChange).toHaveBeenCalledWith("Dictated context");
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it.each([
    { shortcut: "Enter", options: {}, expected: onSubmit },
    { shortcut: "Command+Enter", options: { metaKey: true }, expected: onSubmitAndSend },
    { shortcut: "Ctrl+Enter", options: { ctrlKey: true }, expected: onSubmitAndSend },
  ])(
    "$shortcut while voice processing is pending submits the transcript once it lands",
    async ({ options, expected }) => {
      await using screen = await renderEditor(true);
      await click(screen, "Begin voice processing");

      await pressEnter(screen, options);

      expect(onSubmit).not.toHaveBeenCalled();
      expect(onSubmitAndSend).not.toHaveBeenCalled();

      await click(screen, "Finish voice processing");
      expect(screen.container.querySelector<HTMLTextAreaElement>("textarea")?.value).toBe(
        "Dictated context",
      );
      expect(expected).toHaveBeenCalledExactlyOnceWith("Dictated context");
    },
  );
});
