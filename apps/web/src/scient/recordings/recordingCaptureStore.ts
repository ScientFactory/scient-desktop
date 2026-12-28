import type { ClientSettings, RecordingEngineSelection } from "@t3tools/contracts/settings";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { RecordingSessionType } from "@t3tools/contracts/recordingSession";
import { create } from "zustand";

import type { LessonCaption } from "./lessonCaptions";
import type { LessonTalkRoute } from "./LessonTalk";

export type CaptureStatus = "idle" | "starting" | "recording" | "paused" | "talking" | "saving";
export type CaptureError =
  | "permission"
  | "microphone"
  | "save"
  | "marker"
  | "project"
  | "destination";

type CaptureControls = {
  start: (projectId: string) => void;
  togglePause: () => void;
  mark: () => void;
  stop: () => void;
  discard: () => void;
  talk: () => void;
  endTalk: (message?: string) => void;
};

export type CaptureUi = {
  status: CaptureStatus;
  projectId: string;
  projectTitle: string;
  /** Edited on the session page while it records; empty keeps the readable name. */
  title: string;
  startedAt: number;
  type: RecordingSessionType;
  seconds: number;
  level: number;
  markCount: number;
  captions: readonly LessonCaption[];
  captionsState: "off" | "on" | "delayed";
  error: CaptureError | undefined;
  talkError: string | undefined;
  talkRoute: LessonTalkRoute | null;
  /** What the question being asked needs from the recording. */
  talking: {
    environmentId: EnvironmentId;
    project: string;
    id: string;
    stream: MediaStream;
  } | null;
  talkThread: ThreadId | null;
  endingTalk: boolean;
  resumeAfterTalk: boolean;
  /** The session page shows the recorder; anywhere else a small one stays at the top. */
  onPage: boolean;
  controls: CaptureControls | null;
};

export const useCaptureUi = create<CaptureUi>(() => ({
  status: "idle",
  projectId: "",
  projectTitle: "",
  title: "",
  startedAt: 0,
  type: "lecture",
  seconds: 0,
  level: 0,
  markCount: 0,
  captions: [],
  captionsState: "off",
  error: undefined,
  talkError: undefined,
  talkRoute: null,
  talking: null,
  talkThread: null,
  endingTalk: false,
  resumeAfterTalk: true,
  onPage: false,
  controls: null,
}));

/** Closes the spoken question's call; set by the call while it is open. */
export const captureTalkClose: { current: (() => Promise<boolean>) | null } = { current: null };

export const isCapturing = (status: CaptureStatus) =>
  status === "recording" || status === "paused" || status === "talking" || status === "saving";

/** Starts recording at once, in the given project or the one in use, and shows its page. */
export function openRecordingCapture(projectId = "") {
  const ui = useCaptureUi.getState();
  if (isCapturing(ui.status) || ui.status === "starting") {
    useCaptureUi.setState({ onPage: true });
    return;
  }
  ui.controls?.start(projectId);
}

/** The dictation engine as a recording engine, tried when no recording engine was chosen. */
export function dictationRecordingEngine(
  settings: Pick<
    ClientSettings,
    | "voiceDictationEngine"
    | "voiceCatalogModelId"
    | "voiceCloudSelection"
    | "voiceChatGptInstanceId"
  >,
  environmentId: EnvironmentId | null,
): RecordingEngineSelection | undefined {
  switch (settings.voiceDictationEngine) {
    case "local":
      return settings.voiceCatalogModelId
        ? { kind: "local", modelId: settings.voiceCatalogModelId }
        : undefined;
    case "cloud":
      return settings.voiceCloudSelection &&
        settings.voiceCloudSelection.environmentId === environmentId
        ? { kind: "cloud", engineId: settings.voiceCloudSelection.engineId }
        : undefined;
    case "chatgpt":
      return settings.voiceChatGptInstanceId
        ? { kind: "chatgpt", instanceId: settings.voiceChatGptInstanceId }
        : undefined;
    default:
      return undefined;
  }
}
