// SCIENT-OWNED: comment fields dictate with the engine chosen in Scient's Transcription settings.
import { EnvironmentId } from "@t3tools/contracts";
import { useRef, useState } from "react";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render";

const speech = vi.hoisted(() => ({ available: false }));

vi.mock("./useEnvironmentSpeechInput", () => ({
  useEnvironmentSpeechInput: () => ({
    available: speech.available,
    state: { phase: "idle", error: null, errorAction: null },
    setup: { open: false, setOpen: () => {} },
    start: async () => {},
    stop: async () => {},
    cancel: () => {},
    prewarm: () => {},
    skipPostProcessing: () => {},
    bindRecording: () => ({ stop: async () => {}, cancel: () => {} }),
  }),
}));
vi.mock("./useDictationShortcut", () => ({ useDictationShortcut: () => null }));
vi.mock("~/components/chat/VoiceInputSetup", () => ({ VoiceInputSetup: () => null }));
vi.mock("~/scient/voice/ScientVoiceCommentControl", () => ({
  ScientVoiceCommentControl: (props: {
    ariaLabel: string;
    onTranscript: (text: string) => void;
  }) => (
    <button type="button" onClick={() => props.onTranscript("dictated words")}>
      {props.ariaLabel}
    </button>
  ),
}));

import { TextFieldSpeechControls, useTextFieldSpeech } from "./useTextFieldSpeech";

function CommentField() {
  const [text, setText] = useState("Earlier text");
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const field = useTextFieldSpeech({
    environmentId: EnvironmentId.make("local"),
    ownerKey: "comment",
    text,
    textareaRef,
    onTextChange: setText,
  });
  return (
    <>
      <textarea
        aria-label="Comment"
        ref={textareaRef}
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      <TextFieldSpeechControls speech={field} />
    </>
  );
}

it("dictates into a comment with Scient's engine when T3's destination is not set up", async () => {
  speech.available = false;
  await using screen = await render(<CommentField />);
  await screen.getByRole("button", { name: "Dictate comment" }).click();
  await expect
    .element(screen.getByRole("textbox", { name: "Comment" }))
    .toHaveValue("Earlier text dictated words");
});

it("leaves the comment to T3's dictation when its destination is set up", async () => {
  speech.available = true;
  await using screen = await render(<CommentField />);
  await expect.element(screen.getByRole("button", { name: "Start voice input" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Dictate comment" }).query()).toBeNull();
});
