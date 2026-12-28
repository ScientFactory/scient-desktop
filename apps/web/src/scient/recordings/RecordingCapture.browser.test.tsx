import { expect, it, vi } from "vite-plus/test";
import { page } from "vitest/browser";
import { act, render } from "../../../test/render";
import "../../index.css";
import type { LessonCaption } from "./lessonCaptions";
import { LiveSessionView } from "./LiveSessionView";
import { RecordingCapture } from "./RecordingCapture";
import { openRecordingCapture, useCaptureUi } from "./recordingCaptureStore";

const mocks = vi.hoisted(() => ({
  microphone: vi.fn(),
  command: vi.fn(),
  navigate: vi.fn(),
  captions: vi.fn(),
  setPaused: vi.fn(),
  closeCall: vi.fn(async () => true),
}));
vi.mock("../../speech/requestMicrophone", () => ({ requestMicrophone: mocks.microphone }));
vi.mock("../../speech/browserMicrophones", () => ({
  chooseRecordingMicrophone: async () => "test-mic",
  listBrowserMicrophones: async () => [{ deviceId: "test-mic", label: "Lecture microphone" }],
}));
vi.mock("../../rpc/transcription", () => ({
  transcriptionCommand: mocks.command,
  startLessonTalkThread: vi.fn(),
}));
vi.mock("@tanstack/react-router", async (load) => ({
  ...(await load<typeof import("@tanstack/react-router")>()),
  useRouter: () => ({ navigate: mocks.navigate }),
  useRouterState: () => "/recordings",
}));
vi.mock("../../hooks/useThreadRouteTarget", () => ({ useThreadRouteRef: () => null }));
vi.mock("../../hooks/useSettings", () => ({
  getClientSettings: () => ({ voiceDictationEngine: "auto" }),
  usePrimarySettings: (select: (settings: object) => unknown) => select({}),
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));
vi.mock("./lessonCaptions", () => ({ tapLessonCaptions: mocks.captions }));
vi.mock("./LessonTalk", () => ({
  lessonTalkAgent: () => null,
  LessonTalk: ({
    onEnded,
    closeRef,
  }: {
    onEnded: (error?: string) => void;
    closeRef: { current: (() => Promise<boolean>) | null };
  }) => {
    closeRef.current = mocks.closeCall;
    return <button onClick={() => onEnded("The conversation stopped.")}>Lesson answer</button>;
  },
}));
vi.mock("../../state/entities", () => ({
  readThreadShell: () => undefined,
  useProjects: () => [
    { id: "class", environmentId: "test", workspaceRoot: "/class", title: "Quantum course" },
  ],
}));
vi.mock("../../state/environments", () => ({
  usePrimaryEnvironmentId: () => "test",
  useEnvironmentProviders: () => new Map(),
}));

class Recorder extends EventTarget {
  static isTypeSupported() {
    return true;
  }
  state = "inactive";
  start() {
    this.state = "recording";
  }
  pause() {
    this.state = "paused";
  }
  resume() {
    this.state = "recording";
  }
  requestData() {
    this.dispatchEvent(new BlobEvent("dataavailable", { data: new Blob(["audio"]) }));
  }
  stop() {
    this.requestData();
    this.state = "inactive";
    this.dispatchEvent(new Event("stop"));
  }
}

/** The window as the person sees it: the recorder, and the session page while it records. */
function Window() {
  const live = useCaptureUi((state) => state.onPage && (state.status !== "idle" || !!state.error));
  return (
    <>
      <button onClick={() => openRecordingCapture("class")}>Record</button>
      {live && <LiveSessionView />}
      <RecordingCapture />
    </>
  );
}

it("starts on the first click, recovers from a denied microphone, and opens the saved session", async () => {
  const openSettings = vi.fn(async () => true);
  vi.stubGlobal("desktopBridge", {
    getClientPlatform: () => "darwin",
    openSystemSettings: openSettings,
    checkSystemPermission: async () => openSettings.mock.calls.length > 0,
  });
  vi.stubGlobal("MediaRecorder", Recorder);
  const context = new AudioContext();
  const stream = context.createMediaStreamDestination().stream;
  mocks.microphone
    .mockRejectedValueOnce(new DOMException("denied", "NotAllowedError"))
    .mockResolvedValueOnce(stream);
  mocks.command.mockImplementation(async (action: string) =>
    action === "capture-start"
      ? { captured: true, language: "auto", talk: { openai: false } }
      : action === "capture-finish"
        ? { captured: true, source: "/class/Recording.weba", transcription: "started" }
        : { captured: true },
  );
  await using screen = await render(<Window />);
  try {
    await vi.waitFor(() =>
      expect(mocks.command).toHaveBeenCalledWith(
        "capture-recover",
        "/class",
        {},
        expect.any(AbortSignal),
      ),
    );
    await screen.getByRole("button", { name: "Record", exact: true }).click();
    // No form: the first click asks for the microphone and opens the session's page.
    await expect.element(page.getByText(/Microphone access was denied/)).toBeVisible();
    expect(mocks.microphone).toHaveBeenCalledTimes(1);
    await page.getByRole("button", { name: "Open Settings" }).click();
    expect(openSettings).toHaveBeenCalledWith("microphone");
    await page.getByRole("button", { name: "Try again" }).click();
    await expect.element(page.getByRole("meter", { name: "Microphone level" })).toBeVisible();
    expect(mocks.microphone).toHaveBeenLastCalledWith("test-mic");
    await expect.element(page.getByRole("timer")).toHaveTextContent("0:01");
    await page.getByRole("button", { name: "Pause", exact: true }).click();
    const paused = page.getByRole("timer").element().textContent;
    await page.getByRole("button", { name: "Resume", exact: true }).click();
    await vi.waitFor(() => expect(page.getByRole("timer").element().textContent).not.toBe(paused), {
      timeout: 2500,
    });
    await page.getByRole("textbox", { name: "Session name" }).fill("Thermodynamics 3");
    await page.getByRole("button", { name: "Stop", exact: true }).click();
    await vi.waitFor(() =>
      expect(mocks.navigate).toHaveBeenLastCalledWith({
        to: "/recordings",
        search: { project: "class", source: "/class/Recording.weba" },
      }),
    );
    expect(mocks.command).toHaveBeenCalledWith("capture-finish", "/class", {
      id: expect.any(String),
      lesson: { language: "auto", sessionType: "lecture", title: "Thermodynamics 3" },
    });
    expect(mocks.command).toHaveBeenCalledWith(
      "capture-chunk",
      "/class",
      expect.objectContaining({ index: 0 }),
    );
  } finally {
    vi.unstubAllGlobals();
    await context.close();
  }
});

it("keeps a small recorder with Pause and Stop off the page, and discards from the menu", async () => {
  vi.stubGlobal("MediaRecorder", Recorder);
  const context = new AudioContext();
  const stream = context.createMediaStreamDestination().stream;
  mocks.microphone.mockResolvedValue(stream);
  mocks.command.mockImplementation(async (action: string) =>
    action === "capture-start"
      ? { captured: true, language: "auto", talk: { openai: false } }
      : { captured: true },
  );
  await using screen = await render(<Window />);
  try {
    await screen.getByRole("button", { name: "Record", exact: true }).click();
    await expect.element(page.getByRole("meter", { name: "Microphone level" })).toBeVisible();
    await act(() => useCaptureUi.setState({ onPage: false }));
    await expect.element(page.getByRole("button", { name: "Stop recording" })).toBeVisible();
    await page.getByRole("button", { name: "Pause recording" }).click();
    await expect.element(page.getByRole("button", { name: "Resume recording" })).toBeVisible();
    await page.getByRole("button", { name: "Open the recording" }).click();
    await page.getByRole("button", { name: "More recording actions" }).click();
    await page.getByRole("menuitem", { name: "Discard recording" }).click();
    await vi.waitFor(() =>
      expect(mocks.command).toHaveBeenCalledWith("capture-discard", "/class", {
        id: expect.any(String),
      }),
    );
    await expect
      .element(page.getByRole("button", { name: "Stop recording" }))
      .not.toBeInTheDocument();
    expect(mocks.command).not.toHaveBeenCalledWith(
      "capture-finish",
      expect.anything(),
      expect.anything(),
    );
  } finally {
    vi.unstubAllGlobals();
    await context.close();
  }
});

it("shows live captions, pauses the lesson while you talk, and opens the lesson when it ends", async () => {
  vi.stubGlobal("MediaRecorder", Recorder);
  const context = new AudioContext();
  const stream = context.createMediaStreamDestination().stream;
  mocks.microphone.mockResolvedValue(stream);
  let onCaption!: (caption: LessonCaption) => void;
  mocks.captions.mockImplementation(async (input: { onCaption: typeof onCaption }) => {
    onCaption = input.onCaption;
    return {
      cut: vi.fn(),
      setPaused: mocks.setPaused,
      settle: async () => {},
      close: vi.fn(),
    };
  });
  mocks.command.mockImplementation(async (action: string) =>
    action === "capture-start"
      ? {
          captured: true,
          language: "en",
          captions: { kind: "local", modelId: "whisper" },
          talk: { openai: true },
        }
      : action === "capture-finish"
        ? { captured: true, source: "/class/Lesson.weba", transcription: "started" }
        : { captured: true },
  );
  await using screen = await render(<Window />);
  try {
    await screen.getByRole("button", { name: "Record", exact: true }).click();
    // RecordingCapture only accepts captions once it has installed the active session.
    await expect.element(page.getByRole("button", { name: "Talk", exact: true })).toBeVisible();
    await act(() => onCaption({ window: 0, start: 0, end: 12, text: "Entropy always increases." }));
    await expect.element(page.getByText(/Entropy always increases\./)).toBeVisible();
    const directory = import.meta.env.VITE_SCIENT_RECORDINGS_SCREENSHOTS;
    if (directory) {
      await page.viewport(900, 560);
      await page.screenshot({ path: `${directory}/record-live.png` });
      document.documentElement.classList.add("dark");
      await page.screenshot({ path: `${directory}/record-live-dark.png` });
      document.documentElement.classList.remove("dark");
    }
    await page.getByRole("button", { name: "Talk", exact: true }).click();
    expect(mocks.setPaused).toHaveBeenLastCalledWith(true);
    await expect.element(page.getByRole("button", { name: "Lesson answer" })).toBeVisible();
    await page.getByRole("button", { name: "End and resume" }).click();
    // The call is closed before the lesson records again.
    await vi.waitFor(() => expect(mocks.setPaused).toHaveBeenLastCalledWith(false));
    expect(mocks.closeCall.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.setPaused.mock.invocationCallOrder.at(-1)!,
    );
    await page.getByRole("button", { name: "Talk", exact: true }).click();
    await page.getByRole("button", { name: "Lesson answer" }).click();
    await expect.element(page.getByText("The conversation stopped.")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Resume", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Stop", exact: true }).click();
    await vi.waitFor(() =>
      expect(mocks.navigate).toHaveBeenCalledWith({
        to: "/recordings",
        search: { project: "class", source: "/class/Lesson.weba" },
      }),
    );
    expect(mocks.command).toHaveBeenCalledWith("capture-finish", "/class", {
      id: expect.any(String),
      // Not renamed: it keeps the name its page showed.
      lesson: {
        language: "en",
        sessionType: "lecture",
        title: expect.stringMatching(/^Recording /),
      },
    });
    expect(mocks.command).toHaveBeenCalledWith("capture-start", "/class", {
      id: expect.any(String),
      language: expect.any(String),
      sessionType: "lecture",
    });
  } finally {
    vi.unstubAllGlobals();
    await context.close();
  }
});

it("says when the project can't take the recording, not that the microphone failed", async () => {
  vi.stubGlobal("MediaRecorder", Recorder);
  const context = new AudioContext();
  mocks.microphone.mockResolvedValue(context.createMediaStreamDestination().stream);
  mocks.command.mockImplementation(async (action: string) => {
    if (action === "capture-start") throw new Error("Project folder is missing (404)");
    return { captured: true };
  });
  await using screen = await render(<Window />);
  try {
    await screen.getByRole("button", { name: "Record", exact: true }).click();
    await expect
      .element(page.getByRole("status").filter({ hasText: /Could not record in Quantum course/ }))
      .toBeVisible();
    await expect.element(page.getByRole("button", { name: "Try again" })).toBeVisible();
    await expect.element(page.getByText("Could not open the microphone.")).not.toBeInTheDocument();
  } finally {
    vi.unstubAllGlobals();
    await act(() => useCaptureUi.setState({ onPage: false, error: undefined }));
    await context.close();
  }
});
