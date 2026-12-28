import { act, render, type Screen } from "../../../test/render";

import { describe, expect, it, vi } from "vite-plus/test";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";

vi.mock("~/scient/voice/ScientVoiceCommentControl", () => ({
  ScientVoiceCommentControl: ({
    onBusyChange,
    onTranscript,
  }: {
    onBusyChange?: (busy: boolean) => void;
    onTranscript: (text: string) => void;
  }) => {
    return (
      <>
        <button
          type="button"
          aria-label="Dictate citation comment"
          onClick={() => onTranscript("Dictated context")}
        />
        <button type="button" onClick={() => onBusyChange?.(true)}>
          Begin voice processing
        </button>
        <button
          type="button"
          onClick={() => {
            onTranscript("Dictated context");
            onBusyChange?.(false);
          }}
        >
          Finish voice processing
        </button>
      </>
    );
  },
}));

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
    "blocks $shortcut while voice processing is pending, then submits the transcript",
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

      await pressEnter(screen, options);

      expect(expected).toHaveBeenCalledWith("Dictated context");
    },
  );
});
