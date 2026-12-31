/* oxlint-disable t3code/no-mock-soup-in-tests -- the preview guest, the microphone and the engine are the only fakes. */
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  DesktopPreviewAnnotationVoiceEvent,
  DesktopPreviewAnnotationVoiceState,
} from "@t3tools/contracts/ipc";
import { expect, it, vi } from "vite-plus/test";

import { act, fakeTimers, render } from "../../../test/render";

const guest = vi.hoisted(() => ({
  states: [] as unknown[],
  send: undefined as ((tabId: string, event: unknown) => void) | undefined,
  navigate: vi.fn(),
}));

vi.mock(import("~/env"), async (original) => ({ ...(await original()), isElectron: true }));
vi.mock(import("./previewBridge"), async (original) => ({
  ...(await original()),
  previewBridge: {
    annotationVoice: {
      update: async (state: unknown) => void guest.states.push(state),
      onEvent: (listener: (tabId: string, event: unknown) => void) => {
        guest.send = listener;
        return () => {
          guest.send = undefined;
        };
      },
    },
  } as never,
}));
vi.mock(import("@tanstack/react-router"), async (original) => ({
  ...(await original()),
  useNavigate: () => guest.navigate,
}));
vi.mock("~/scient/voice/voiceRecorder", () => import("~/scient/voice/dictationTestKit"));
vi.mock("~/scient/voice/useDictationSetup", () => import("~/scient/voice/dictationTestKit"));

import {
  passDoubleClick,
  resetTestDictation,
  testDictation,
  testMicrophone,
  testTranscriber,
} from "~/scient/voice/dictationTestKit";
import { readVoiceRecording, resetVoiceRecordingForTests } from "~/scient/voice/voiceRecording";
import { PreviewAnnotationSpeech } from "./PreviewAnnotationSpeech";

const threadRef = {
  environmentId: EnvironmentId.make("environment-1"),
  threadId: ThreadId.make("thread-1"),
};
const last = () => guest.states.at(-1) as DesktopPreviewAnnotationVoiceState;
const drafts = () =>
  (guest.states as DesktopPreviewAnnotationVoiceState[]).flatMap(({ draft }) => draft ?? []);
const send = (action: DesktopPreviewAnnotationVoiceEvent["action"], text = "") =>
  act(async () =>
    guest.send!("tab-1", { sessionId: "voice-1", text, cursor: text.length, action }),
  );

async function open() {
  resetTestDictation();
  guest.states.length = 0;
  guest.navigate.mockClear();
  const screen = await render(
    <PreviewAnnotationSpeech
      threadRef={threadRef}
      tabId="tab-1"
      config={{ sessionId: "voice-1", shortcuts: [] }}
      keybindings={[]}
    />,
  );
  return {
    screen,
    [Symbol.asyncDispose]: async () => {
      await screen.unmount();
      resetVoiceRecordingForTests();
    },
  };
}

it("adds a dictated comment after what was typed meanwhile", async () => {
  await using _view = await open();
  expect(last()).toMatchObject({ available: true, phase: "idle" });
  await send("start", "Move");
  await act(async () => testMicrophone.options!.onLevel!(0.3));
  await vi.waitFor(() => expect(last().level).toBeGreaterThan(0));
  expect(last()).toMatchObject({
    phase: "recording",
    freezesEditor: false,
    blocksSubmission: true,
  });
  await send("sync", "Move this");
  passDoubleClick();
  await send("stop", "Move this");
  await vi.waitFor(() => expect(last().phase).toBe("idle"));
  expect(drafts()).toEqual([{ append: "dictated words" }]);
});

it("keeps a failed recording through a sign-in, then retries it", async () => {
  await using _view = await open();
  testTranscriber.transcribe.mockRejectedValueOnce(
    new Error("Sign in to ChatGPT to dictate.", { cause: { reason: "signed-out" } }),
  );
  await send("start");
  testDictation.signedIn = false;
  passDoubleClick();
  await send("stop");
  await vi.waitFor(() => expect(last()).toMatchObject({ phase: "error", errorAction: "settings" }));
  await send("settings");
  expect(guest.navigate).toHaveBeenCalledExactlyOnceWith({ to: "/settings/providers" });

  testDictation.signedIn = true;
  await _view.screen.rerender(
    <PreviewAnnotationSpeech
      threadRef={threadRef}
      tabId="tab-1"
      config={{ sessionId: "voice-1", shortcuts: [] }}
      keybindings={[]}
    />,
  );
  await vi.waitFor(() => expect(last().errorAction).toBe("retry"));
  await send("start");
  await vi.waitFor(() => expect(drafts()).toEqual([{ append: "dictated words" }]));
  expect(testMicrophone.start).toHaveBeenCalledOnce();
});

it("keeps Retry explicit while a recording with no recognized words is retained", async () => {
  await using _view = await open();
  using _time = fakeTimers();
  testTranscriber.transcribe.mockResolvedValueOnce({ text: "" });
  await send("start");
  passDoubleClick();
  await send("stop");
  await vi.waitFor(() => expect(last().errorAction).toBe("retry"));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(3000);
  });
  expect(last().errorAction).toBe("retry");
  await send("start");
  await vi.waitFor(() => expect(drafts()).toEqual([{ append: "dictated words" }]));
  expect(testMicrophone.start).toHaveBeenCalledOnce();
});

it("ends with its annotation", async () => {
  await using view = await open();
  await send("start");
  expect(readVoiceRecording()?.phase).toBe("recording");
  await view.screen.unmount();
  expect(readVoiceRecording()).toBeNull();
  expect(testTranscriber.transcribe).not.toHaveBeenCalled();
});
