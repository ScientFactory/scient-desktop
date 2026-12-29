import { dictationRecordingEngine } from "../voice/dictationRecordingEngine";
import { DEFAULT_RECORDING_DEFAULTS } from "@t3tools/contracts/settings";
import { RecordingSessionType } from "@t3tools/contracts/recordingSession";
import { type ThreadId } from "@t3tools/contracts/baseSchemas";
import { type VoiceTranscriptionLanguage } from "@t3tools/contracts/voice";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useRouter, useRouterState } from "@tanstack/react-router";
import { useGT, useLocale } from "gt-react";
import { PauseIcon, PlayIcon, SquareIcon } from "lucide-react";
import { useEffect, useRef } from "react";
import { randomUUID } from "../../lib/utils";
import { captureTalkClose, isCapturing, useCaptureUi } from "./recordingCaptureStore";
import { Button } from "../../components/ui/button";
import { getClientSettings, usePrimarySettings } from "../../hooks/useSettings";
import { readThreadShell, useProjects } from "../../state/entities";
import { useEnvironmentProviders, usePrimaryEnvironmentId } from "../../state/environments";
import { useAtomCommand } from "../../state/use-atom-command";
import { useThreadRouteRef } from "../../hooks/useThreadRouteTarget";
import { chooseRecordingMicrophone } from "../../speech/browserMicrophones";
import { requestMicrophone } from "../../speech/requestMicrophone";
import { startLessonTalkThread, transcriptionCommand } from "../../rpc/transcription";
import { dictationCommand, makeDictationTranscriber } from "../voice/chatGptDictation";
import type { Project } from "./recordingTypes";
import { captureElapsed, recordingTime } from "./recordingPresentation";
import { fail } from "../../lib/compilerSafe";
import { type LessonCaptionsTap, tapLessonCaptions } from "./lessonCaptions";
import { lessonTalkAgent } from "./LessonTalk";
import { awaitingEngine } from "./startTranscription";
import { toastManager } from "../../components/ui/toast";

type Session = {
  recorder: MediaRecorder;
  stream: MediaStream;
  save: Promise<unknown>;
  stopped: Promise<void>;
  context: AudioContext;
  analyser: AnalyserNode;
  samples: Uint8Array<ArrayBuffer>;
  started: number | undefined;
  elapsed: number;
  id: string;
  project: Project;
  language: string;
  markers: number;
  captions: LessonCaptionsTap | undefined;
  wakeLock: WakeLockSentinel | undefined;
  /** The thread ChatGPT's answers come from, made at the first question. */
  talkThread: ThreadId | null;
  /** Pieces saved so far; one that fails is retried until it is saved. */
  failedSaves: number;
  /** Thrown away: pieces still being saved are dropped. */
  discarded: boolean;
};

/** Captions kept on screen; the saved captions file has them all. */
const SHOWN_CAPTIONS = 40;
const SAVE_RETRY_MS = 2_000;
const CAPTION_SETTLE_MS = 8_000;

function captureClock() {
  return performance.now();
}

const toBase64 = (bytes: Uint8Array) => {
  let text = "";
  for (let offset = 0; offset < bytes.length; offset += 8_192)
    text += String.fromCharCode(...bytes.subarray(offset, offset + 8_192));
  return btoa(text);
};

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Keeps the screen, and so the computer, awake while a lesson records; best effort. */
async function holdAwake() {
  try {
    return await navigator.wakeLock?.request("screen");
  } catch {
    return undefined;
  }
}

const LAST_PROJECT_KEY = "scient:recording-project";
/** The project the last recording went to, so the next one starts there. */
const lastProject = () => {
  try {
    return localStorage.getItem(LAST_PROJECT_KEY) ?? "";
  } catch {
    return "";
  }
};
const rememberProject = (id: string) => {
  try {
    localStorage.setItem(LAST_PROJECT_KEY, id);
  } catch {
    // Remembering is a convenience; recording works without it.
  }
};

const set = useCaptureUi.setState;

/** The project's server would not start a recording there, for example its folder is gone. */
const projectUnavailable = "ProjectUnavailable";

/**
 * Records sessions from the microphone. Mounted once for the window, so a recording goes on while
 * the person moves around; its page and the small recorder at the top only show what it holds.
 */
export function RecordingCapture() {
  const gt = useGT();
  const locale = useLocale();
  const router = useRouter();
  const environmentId = usePrimaryEnvironmentId();
  const projects = useProjects().filter(
    (project) => !project.isScratch && project.environmentId === environmentId,
  );
  const providers = useEnvironmentProviders();
  const runDictation = useAtomCommand(dictationCommand, { reportFailure: false });
  const defaults =
    usePrimarySettings((settings) => settings.recordingDefaults) ?? DEFAULT_RECORDING_DEFAULTS;
  const [sessionType, setSessionType] = useLocalStorage(
    "scient:recording-session-type",
    "lecture",
    RecordingSessionType,
  );
  const routeThread = useThreadRouteRef();
  const routeThreadProject = routeThread ? readThreadShell(routeThread)?.projectId : undefined;
  const status = useCaptureUi((state) => state.status);
  const session = useRef<Session | null>(null);
  /** The question being asked; ending one makes its late results stale. */
  const talkAttempt = useRef(0);
  /** An End in progress; another End waits for it. */
  const ending = useRef(false);
  const chatGptAgent = environmentId ? lessonTalkAgent(providers.get(environmentId)) : null;

  const captureProjects = JSON.stringify(projects.map((project) => project.workspaceRoot));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- recovers unfinished microphone writes when project roots become available.
  useEffect(() => {
    const paths: string[] = JSON.parse(captureProjects);
    if (!paths.length) return;
    const controller = new AbortController();
    const recover = () => {
      for (const path of paths)
        void transcriptionCommand("capture-recover", path, {}, controller.signal).catch(
          () => undefined,
        );
    };
    recover();
    // A renderer can restart before the old capture's lease expires.
    const retry = setTimeout(recover, 13_000);
    return () => {
      controller.abort();
      clearTimeout(retry);
    };
  }, [captureProjects]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- samples the live microphone and keeps the interrupted-capture lease current.
  useEffect(() => {
    // The lease is kept while saving too, so a slow save is never taken for an abandoned one.
    if (!isCapturing(status)) return;
    const current = session.current;
    if (!current) return;
    const meter = setInterval(() => {
      let level = 0;
      if (current.started !== undefined) {
        current.analyser.getByteTimeDomainData(current.samples);
        for (const sample of current.samples) level = Math.max(level, Math.abs(sample - 128) / 128);
      }
      set({ level, seconds: Math.floor(captureElapsed(current, captureClock()) / 1000) });
    }, 100);
    const lease = setInterval(() => {
      void transcriptionCommand("capture-touch", current.project.workspaceRoot, {
        id: current.id,
      }).catch(() => undefined);
    }, 4000);
    return () => {
      clearInterval(meter);
      clearInterval(lease);
    };
  }, [status]);

  /** Saves one piece, retrying until it is saved; a failure shows, and later pieces wait. */
  const savePiece = async (current: Session, input: Record<string, unknown>) => {
    for (;;) {
      if (current.discarded) return;
      try {
        await transcriptionCommand("capture-chunk", current.project.workspaceRoot, {
          id: current.id,
          ...(input as { format: "webm" | "m4a"; index: number; bytes: string }),
        });
        if (current.failedSaves > 0) {
          current.failedSaves = 0;
          set((state) => (state.error === "save" ? { error: undefined } : state));
        }
        return;
      } catch (cause) {
        current.failedSaves += 1;
        set({ error: "save" });
        // The server refused the piece, as for a recording already saved: retrying can't help.
        if (cause instanceof Error && /\(4\d\d\)/.test(cause.message)) return;
        await wait(SAVE_RETRY_MS);
      }
    }
  };

  /** Starts captions on the recorder's stream; they begin with the recording, never before. */
  const openCaptions = async (
    current: Session,
    engine: NonNullable<Awaited<ReturnType<typeof captureStart>>["captions"]>,
  ) => {
    if (!environmentId) return;
    const transcriber = makeDictationTranscriber(runDictation, environmentId, engine);
    const language =
      current.language === "auto" ? undefined : (current.language as VoiceTranscriptionLanguage);
    try {
      return await tapLessonCaptions({
        stream: current.stream,
        transcribe: async (clip, signal) =>
          (
            await transcriber.transcribe(
              {
                audioBase64: clip.base64,
                mimeType: "audio/wav",
                sampleRateHz: clip.sampleRateHz,
                durationMs: clip.durationMs,
                ...(language ? { language } : {}),
              },
              signal,
            )
          ).text,
        save: (caption) =>
          transcriptionCommand("capture-caption", current.project.workspaceRoot, {
            id: current.id,
            ...caption,
          }).then(() => undefined),
        onCaption: (caption) => {
          if (session.current !== current) return;
          set((state) => ({
            captionsState: "on",
            captions: [...state.captions, caption].slice(-SHOWN_CAPTIONS),
          }));
        },
        onDelayed: () => {
          if (session.current === current) set({ captionsState: "delayed" });
        },
      });
    } catch {
      return undefined;
    }
  };

  const captureStart = (project: Project, id: string) =>
    transcriptionCommand("capture-start", project.workspaceRoot, {
      id,
      language: defaults.language ?? "auto",
      sessionType: useCaptureUi.getState().type,
    });

  /** Where a new recording goes: the project asked for, the one in use, else the last used. */
  const pickProject = (requested: string) =>
    projects.find(({ id }) => id === requested) ??
    projects.find(({ id }) => id === routeThreadProject) ??
    projects.find(({ id }) => id === lastProject()) ??
    projects[0];

  const start = async (requested: string) => {
    const target = pickProject(requested);
    if (useCaptureUi.getState().status !== "idle") return;
    if (!target) {
      set({ error: "project" });
      return;
    }
    rememberProject(target.id);
    // The page opens at once; the microphone joins it a moment later.
    set({
      status: "starting",
      onPage: true,
      projectId: target.id,
      projectTitle: target.title,
      title: "",
      startedAt: Date.now(),
      type: sessionType,
      seconds: 0,
      level: 0,
      markCount: 0,
      error: undefined,
      talkError: undefined,
      captions: [],
      captionsState: "off",
      talkThread: null,
      talking: null,
    });
    void router.navigate({ to: "/recordings" });
    let stream: MediaStream | undefined;
    let context: AudioContext | undefined;
    try {
      const microphone =
        getClientSettings().recordingMicrophone || (await chooseRecordingMicrophone());
      stream = await requestMicrophone(microphone);
      const mimeType = ["audio/webm;codecs=opus", "audio/mp4"].find((type) =>
        MediaRecorder.isTypeSupported(type),
      );
      if (!mimeType) fail("Recording format unavailable");
      const recorder = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 64_000 });
      const id = randomUUID();
      const format = mimeType.startsWith("audio/webm") ? "webm" : "m4a";
      const lesson = await captureStart(target, id).catch(() => {
        fail(projectUnavailable);
      });
      context = new AudioContext();
      const analyser = context.createAnalyser();
      analyser.fftSize = 1024;
      context.createMediaStreamSource(stream).connect(analyser);
      void context.resume().catch(() => undefined);
      const stopped = new Promise<void>((resolve) =>
        recorder.addEventListener("stop", () => resolve(), { once: true }),
      );
      const current: Session = {
        recorder,
        stream,
        save: Promise.resolve(),
        stopped,
        context,
        analyser,
        samples: new Uint8Array(analyser.fftSize),
        started: captureClock(),
        elapsed: 0,
        id,
        project: target,
        language: lesson.language,
        markers: 0,
        captions: undefined,
        wakeLock: await holdAwake(),
        talkThread: null,
        failedSaves: 0,
        discarded: false,
      };
      let index = 0;
      recorder.addEventListener("dataavailable", ({ data }) => {
        if (!data.size) return;
        current.save = current.save.then(async () => {
          for (let offset = 0; offset < data.size; offset += 16_000) {
            if (current.discarded) return;
            const bytes = new Uint8Array(await data.slice(offset, offset + 16_000).arrayBuffer());
            await savePiece(current, { format, index, bytes: toBase64(bytes) });
            index += 1;
          }
        });
      });
      recorder.addEventListener("error", () => set({ error: "microphone" }));
      if (lesson.captions) current.captions = await openCaptions(current, lesson.captions);
      recorder.start(1000);
      current.started = captureClock();
      session.current = current;
      set({
        status: "recording",
        talkRoute: chatGptAgent
          ? { kind: "chatgpt", instanceId: chatGptAgent }
          : lesson.talk.openai
            ? { kind: "openai" }
            : null,
        captionsState: current.captions ? "on" : "off",
      });
    } catch (cause) {
      stream?.getTracks().forEach((track) => track.stop());
      void context?.close().catch(() => undefined);
      set({
        status: "idle",
        error:
          cause instanceof Error && cause.message === projectUnavailable
            ? "destination"
            : cause instanceof DOMException && cause.name === "NotAllowedError"
              ? "permission"
              : "microphone",
      });
    }
  };

  const pauseRecording = (current: Session) => {
    current.recorder.requestData();
    current.recorder.pause();
    current.captions?.setPaused(true);
    current.elapsed = captureElapsed(current, captureClock());
    current.started = undefined;
  };

  const resumeRecording = (current: Session) => {
    current.recorder.resume();
    current.captions?.setPaused(false);
    current.started = captureClock();
  };

  const togglePause = () => {
    const current = session.current;
    if (!current) return;
    const now = useCaptureUi.getState().status;
    if (now === "recording") {
      pauseRecording(current);
      set({ status: "paused" });
    } else if (now === "paused") {
      resumeRecording(current);
      set({ status: "recording" });
    }
  };

  /** Ends the question: the call is closed before the lesson records again. */
  const endTalk = async (message?: string) => {
    const current = session.current;
    if (!current || ending.current) return;
    ending.current = true;
    set({ endingTalk: true });
    const attempt = (talkAttempt.current += 1);
    if (message) set({ talkError: message });
    const close = captureTalkClose.current;
    captureTalkClose.current = null;
    // A call that doesn't go quiet in time leaves the lesson paused rather than recording it.
    const quiet = close ? await close().catch(() => false) : true;
    ending.current = false;
    set({ endingTalk: false });
    if (session.current !== current || talkAttempt.current !== attempt) return;
    set({ talking: null });
    if (useCaptureUi.getState().resumeAfterTalk && !message && quiet) {
      resumeRecording(current);
      set({ status: "recording" });
    } else set({ status: "paused" });
  };

  /** Pauses the lesson, so neither the question nor the answer is recorded, and asks. */
  const talk = async () => {
    const current = session.current;
    const { talkRoute, status: now } = useCaptureUi.getState();
    if (!current || !talkRoute || (now !== "recording" && now !== "paused")) return;
    const attempt = (talkAttempt.current += 1);
    const live = () => talkAttempt.current === attempt && session.current === current;
    set({ talkError: undefined, resumeAfterTalk: now === "recording" });
    if (now === "recording") pauseRecording(current);
    set({ status: "talking" });
    // What was said just before the question is captioned first, so the answer can use it.
    await current.captions?.settle(CAPTION_SETTLE_MS);
    if (talkRoute.kind === "chatgpt" && !current.talkThread) {
      try {
        const thread = await startLessonTalkThread(current.project.workspaceRoot, current.id);
        if (!("threadId" in thread)) fail("No model for the conversation");
        current.talkThread = thread.threadId as ThreadId;
      } catch {
        if (live()) void endTalk(gt`Could not start the conversation.`);
        return;
      }
    }
    if (!live()) return;
    set({
      talkThread: current.talkThread,
      talking: {
        environmentId: current.project.environmentId,
        project: current.project.workspaceRoot,
        id: current.id,
        stream: current.stream,
      },
    });
  };

  const mark = () => {
    const current = session.current;
    if (!current || current.markers >= 1000) return;
    current.markers++;
    const seconds = captureElapsed(current, captureClock()) / 1000;
    set({ markCount: current.markers });
    current.save = current.save.then(async () => {
      await transcriptionCommand("capture-mark", current.project.workspaceRoot, {
        id: current.id,
        time: seconds,
      }).catch(() => {
        current.markers--;
        set({ markCount: current.markers, error: "marker" });
      });
    });
  };

  const release = (current: Session) => {
    current.stream.getTracks().forEach((track) => track.stop());
    void current.context.close().catch(() => undefined);
    void current.wakeLock?.release().catch(() => undefined);
    session.current = null;
    talkAttempt.current += 1;
    void captureTalkClose.current?.();
    captureTalkClose.current = null;
    set({ talkThread: null, talking: null });
  };

  const stop = async () => {
    const current = session.current;
    if (!current || useCaptureUi.getState().status === "saving") return;
    set({ status: "saving" });
    try {
      current.captions?.close();
      if (current.recorder.state !== "inactive") current.recorder.stop();
      await current.stopped;
      current.stream.getTracks().forEach((track) => track.stop());
      await current.save;
      const { title, type, startedAt } = useCaptureUi.getState();
      // Without a typed name the recording keeps the one its page showed, not its file name.
      const name =
        title.trim() ||
        gt`Recording ${{
          time: new Intl.DateTimeFormat(locale, { timeStyle: "short" }).format(startedAt),
        }}`;
      setSessionType(type);
      const prefer = dictationRecordingEngine(getClientSettings(), environmentId);
      const finished = await transcriptionCommand("capture-finish", current.project.workspaceRoot, {
        id: current.id,
        lesson: {
          language: current.language,
          sessionType: type,
          title: name,
          ...(prefer ? { prefer } : {}),
        },
      });
      const { source } = finished;
      if (!source) fail("No recording was saved");
      if (finished.transcription === "unavailable") awaitingEngine.add(source);
      release(current);
      set({ status: "idle", onPage: false, error: undefined });
      // The session's page opens where the recorder was; it shows the transcription's progress.
      void router.navigate({
        to: "/recordings",
        search: { project: current.project.id, source },
      });
    } catch {
      // The pieces stay on disk, and the next look at the project recovers them.
      release(current);
      set({ status: "idle", onPage: false });
      toastManager.add({ type: "error", title: gt`Could not save the recording` });
    }
  };

  const discard = async () => {
    const current = session.current;
    if (!current) return;
    current.discarded = true;
    current.captions?.close();
    if (current.recorder.state !== "inactive") current.recorder.stop();
    release(current);
    set({ status: "idle", onPage: false, error: undefined });
    await transcriptionCommand("capture-discard", current.project.workspaceRoot, {
      id: current.id,
    }).catch(() => undefined);
  };

  const controls = {
    start: (projectId: string) => void start(projectId),
    togglePause,
    mark,
    stop: () => void stop(),
    discard: () => void discard(),
    talk: () => void talk(),
    endTalk: (message?: string) => void endTalk(message),
  };
  const latest = useRef(controls);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the published controls call this render's handlers.
  useEffect(() => {
    latest.current = controls;
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes this recorder's controls to the pages that show it.
  useEffect(() => {
    set({
      controls: {
        start: (projectId) => latest.current.start(projectId),
        togglePause: () => latest.current.togglePause(),
        mark: () => latest.current.mark(),
        stop: () => latest.current.stop(),
        discard: () => latest.current.discard(),
        talk: () => latest.current.talk(),
        endTalk: (message) => latest.current.endTalk(message),
      },
    });
    return () => set({ controls: null });
  }, []);

  return <MiniRecorder />;
}

/** The recorder at the top of the window while its session's page is out of view. */
function MiniRecorder() {
  const gt = useGT();
  const router = useRouter();
  const status = useCaptureUi((state) => state.status);
  const seconds = useCaptureUi((state) => state.seconds);
  const onPage = useCaptureUi((state) => state.onPage);
  const controls = useCaptureUi((state) => state.controls);
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  if (!isCapturing(status) || (onPage && pathname === "/recordings")) return null;
  return (
    <div
      role="group"
      aria-label={gt`Recording`}
      className="fixed left-1/2 top-1 z-50 flex -translate-x-1/2 items-center gap-0.5 rounded-lg border bg-popover p-0.5 shadow-sm [-webkit-app-region:no-drag]"
    >
      <Button
        variant="ghost"
        size="sm"
        aria-label={gt`Open the recording`}
        onClick={() => {
          set({ onPage: true });
          void router.navigate({ to: "/recordings" });
        }}
      >
        <span
          aria-hidden
          className={`size-2 rounded-full ${status === "recording" ? "bg-destructive" : "bg-muted-foreground"}`}
        />
        <span className="tabular-nums">{recordingTime(seconds)}</span>
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        disabled={status === "saving" || status === "talking"}
        aria-label={status === "paused" ? gt`Resume recording` : gt`Pause recording`}
        onClick={() => controls?.togglePause()}
      >
        {status === "paused" ? <PlayIcon /> : <PauseIcon />}
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        disabled={status === "saving"}
        aria-label={gt`Stop recording`}
        onClick={() => controls?.stop()}
      >
        <SquareIcon />
      </Button>
    </div>
  );
}
