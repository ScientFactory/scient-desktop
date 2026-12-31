import type { DictationVocabulary } from "@t3tools/contracts/transcriptionWords";
import { useStableCallback } from "~/hooks/useStableCallback";
import { msg, useMessages } from "gt-react";
import { useEffect, useLayoutEffect, useReducer, useRef, useState } from "react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { VoiceDictationEngine, VoiceLanguagePreference } from "@t3tools/contracts/voice";

import type { MessageResolver } from "../../i18n/messages.ts";
import { randomUUID } from "../../lib/utils.ts";

import { type VoiceRecorderErrorKind, useVoiceRecorder } from "./useVoiceRecorder.ts";
import { SIGN_IN_TO_DICTATE_MESSAGE } from "./chatGptDictation.ts";
import type { VoiceSetupClient, VoiceSetupSnapshot } from "./voiceClient.ts";
import {
  captureVoiceDraftDelivery,
  reportVoiceDraftFailure,
  type VoiceDraftOrigin,
} from "./voiceDraftDelivery.ts";
import { describeVoiceError } from "./voiceErrorPresentation.ts";
import {
  cancelVoiceJob,
  cancelVoiceJobsForOwner,
  clearVoiceJobError,
  discardFailedVoiceRecording,
  finishVoiceJobWithOriginal,
  setVoiceJobError,
  startVoiceJob,
  readFailedVoiceRecording,
  useFailedVoiceRecording,
  useVoiceJob,
  useVoiceJobError,
  type VoiceJobTranscriber,
} from "./voiceProcessing.ts";
import type { VoiceWavClip } from "./voiceWavEncoder.ts";
import { useBeginVoiceAnalytics, useRecordScientAnalytics } from "../analytics/client.ts";
import type { VoiceTranscriptCorrectionClient } from "./voiceTranscriptCorrectionClient.ts";

import { observation, elapsed, type Observe } from "../analytics/experience";
import { languageGroup, type Dictation } from "./dictationMeasure";

export type VoicePhase =
  | "idle"
  | "setup-prompt"
  | "downloading"
  | "requesting-permission"
  | "recording"
  | "transcribing"
  | "correcting";

const modelSetupFailedMessage = (m: MessageResolver) =>
  m(msg("Voice setup didn't finish. Try again."));
const ARM_DELAY_MS = 250;

interface VoiceControllerOptions {
  readonly client: VoiceSetupClient | null;
  readonly requestMicrophoneAccess?: VoiceSetupClient["requestMicrophoneAccess"];
  readonly correctionClient?: VoiceTranscriptCorrectionClient | null;
  readonly correctionEnabled?: boolean;
  readonly languagePreference?: VoiceLanguagePreference;
  /**
   * Who transcribes. ChatGPT needs `chatGpt`, a provider signed in to ChatGPT. `auto` offers
   * ChatGPT beside the local models when a sign-in exists, and otherwise dictates locally.
   */
  readonly engine?: VoiceDictationEngine;
  readonly loadVocabulary?: () => Promise<DictationVocabulary>;
  readonly cloud?: VoiceJobTranscriber | null;
  readonly chatGpt?: VoiceJobTranscriber | null;
  /** Why ChatGPT can't dictate while `chatGpt` is null: a missing sign-in, or an old agent. */
  readonly chatGptUnavailableMessage?: string;
  /** Saves the engine chosen when `auto` offered ChatGPT beside the local models. */
  readonly onEngineChosen?: (engine: "local" | "chatgpt") => void;
  readonly environmentId?: EnvironmentId;
  /**
   * The composer draft a stop click commits to. With an origin, a committed
   * dictation outlives this control and lands in that draft; without one it
   * stays local, ends with the control and uses the callbacks below.
   */
  readonly draftOrigin?: VoiceDraftOrigin | null;
  /**
   * Identity of the field local dictation fills, such as one question's answer.
   * Local dictation is delivered only to the field it started in; when the field
   * changes or closes first, the dictation ends with it.
   */
  readonly localFieldKey?: string | null;
  readonly escapeHandledByShortcut?: boolean;
  readonly onTranscript: (text: string) => void;
  readonly onRequestSubmit?: () => void;
}

interface VoiceCompletionCallbacks {
  readonly onTranscript: (text: string) => void;
  readonly onRequestSubmit: (() => void) | undefined;
}

interface VoiceCompletionCallbacksRef {
  current: VoiceCompletionCallbacks;
}

export function routeCompletedVoiceTranscription(
  callbacksRef: VoiceCompletionCallbacksRef,
  text: string,
  send: boolean,
  scheduleSubmit: (callback: () => void) => void = (callback) => {
    requestAnimationFrame(callback);
  },
): void {
  callbacksRef.current.onTranscript(text);
  if (send && callbacksRef.current.onRequestSubmit) {
    scheduleSubmit(() => callbacksRef.current.onRequestSubmit?.());
  }
}

export interface ScientVoiceController {
  readonly phase: VoicePhase;
  readonly waitingForWorker: boolean;
  readonly levels: readonly number[];
  readonly elapsedMs: number;
  readonly errorMessage: string | null;
  readonly microphonePermissionDenied: boolean;
  readonly downloadPercent: number;
  readonly modelSnapshot: VoiceSetupSnapshot | null;
  /** The setup prompt offers ChatGPT beside the local models. */
  readonly chatGptOffered: boolean;
  activate: () => Promise<void>;
  /** Dictates with ChatGPT from the setup prompt, and keeps it as the engine. */
  chooseChatGpt: () => Promise<void>;
  setupModel: (modelId?: string) => Promise<void>;
  dismissSetup: () => void;
  stop: (send: boolean) => Promise<void>;
  cancel: () => Promise<void>;
  useOriginal: () => void;
  /** Transcribes the recording whose transcription failed; null when there is none. */
  readonly retry: (() => Promise<void>) | null;
}

export function formatVoiceTimer(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes.toString().padStart(2, "0")}:${seconds.toString().padStart(2, "0")}`;
}

function describeVoiceRecorderError(kind: VoiceRecorderErrorKind, m: MessageResolver): string {
  switch (kind) {
    case "permission-denied":
      return m(msg("Allow microphone access in your system privacy settings, then try again."));
    case "no-microphone":
      return m(msg("No microphone found. Connect one and try again."));
    case "device-in-use":
      return m(msg("Your microphone is busy in another app. Close it and try again."));
    case "unsupported":
      return m(msg("Voice recording isn't available in this environment."));
    case "unknown":
      return m(msg("Couldn't start recording. Try again."));
  }
}

export function describeMicrophoneAccessRefusal(
  access: "denied" | "restricted",
  platform: string | undefined,
  m: MessageResolver,
): string {
  if (platform === "win32") {
    return m(
      msg(
        "Microphone access is off. In Windows Settings > Privacy & security > Microphone, turn on microphone access and access for desktop apps, then try again.",
      ),
    );
  }
  return access === "restricted"
    ? m(
        msg(
          "Microphone access is restricted by this Mac. Check parental controls or contact your administrator.",
        ),
      )
    : m(msg("Microphone access is off. Enable Scient in System Settings, then restart Scient."));
}

function percent(progress: { downloadedBytes: number; totalBytes: number } | null): number {
  if (!progress || progress.totalBytes <= 0) return 0;
  return Math.min(100, Math.round((progress.downloadedBytes / progress.totalBytes) * 100));
}

type RecordingEngine = "local" | "cloud" | "chatgpt";

const engineClassOf = (engine: RecordingEngine) =>
  engine === "chatgpt" ? "chatgpt" : engine === "cloud" ? "other" : "local-whisper";

export function useScientVoiceController({
  client,
  requestMicrophoneAccess: requestMicrophoneAccessOption,
  correctionClient = null,
  correctionEnabled = false,
  languagePreference = "auto",
  engine = "local",
  loadVocabulary,
  chatGpt = null,
  cloud = null,
  chatGptUnavailableMessage = SIGN_IN_TO_DICTATE_MESSAGE,
  onEngineChosen,
  environmentId,
  draftOrigin = null,
  localFieldKey = null,
  escapeHandledByShortcut = false,
  onTranscript,
  onRequestSubmit,
}: VoiceControllerOptions): ScientVoiceController {
  // Stable: committed jobs and callbacks outlive this render and read the current language.
  const m = useStableCallback(useMessages());
  // Not a parameter default: React Compiler cannot reorder a default that reads another parameter.
  const requestMicrophoneAccess = requestMicrophoneAccessOption ?? client?.requestMicrophoneAccess;
  const recordAnalytics = useStableCallback(useRecordScientAnalytics());
  // The engine of the recording in progress, fixed when it starts.
  const recordingTranscriberRef = useRef<VoiceJobTranscriber | null>(null);
  const recordingEngineRef = useRef<RecordingEngine>("local");
  const [chatGptOfferedState, setChatGptOffered] = useState(false);
  const attempt = useRef<Dictation | undefined>(undefined);
  const previous = useRef<{
    context: string | undefined;
    engine: string;
    at: number;
    failed: boolean;
  } | null>(null);
  const setup = useRef<Observe | undefined>(undefined);
  const dimensions = {
    destination: draftOrigin ? "composer" : "field",
    languageGroup: languageGroup(languagePreference),
  };
  const failedRecording = useStableCallback((reason: string) => {
    const active = attempt.current;
    if (!active) return;
    active.observe("mic_failed", { ...active.fields, reason, elapsedMs: elapsed(active.start) });
    attempt.current = undefined;
    if (previous.current) previous.current.failed = true;
  });
  const beginVoiceAnalytics = useBeginVoiceAnalytics(environmentId);
  const [{ localPhase, errorMessage, microphonePermissionDenied }, dispatchController] = useReducer(
    (
      state: {
        localPhase: VoicePhase;
        errorMessage: string | null;
        microphonePermissionDenied: boolean;
      },
      action:
        | { type: "phase"; phase: VoicePhase }
        | { type: "error"; message: string | null }
        | { type: "permission"; denied: boolean }
        | { type: "recorder-error"; kind: VoiceRecorderErrorKind; message: string },
    ) => {
      switch (action.type) {
        case "phase":
          return state.localPhase === action.phase ? state : { ...state, localPhase: action.phase };
        case "error":
          return state.errorMessage === action.message
            ? state
            : { ...state, errorMessage: action.message };
        case "permission":
          return state.microphonePermissionDenied === action.denied
            ? state
            : { ...state, microphonePermissionDenied: action.denied };
        case "recorder-error":
          return state.localPhase === "idle" &&
            state.microphonePermissionDenied === (action.kind === "permission-denied") &&
            state.errorMessage === action.message
            ? state
            : {
                ...state,
                localPhase: "idle" as const,
                microphonePermissionDenied: action.kind === "permission-denied",
                errorMessage: action.message,
              };
      }
    },
    { localPhase: "idle", errorMessage: null, microphonePermissionDenied: false },
  );
  const setPhaseState = (phase: VoicePhase) => dispatchController({ type: "phase", phase });
  const setErrorMessage = (message: string | null) =>
    dispatchController({ type: "error", message });
  const setMicrophonePermissionDenied = (denied: boolean) =>
    dispatchController({ type: "permission", denied });
  const [downloadProgress, setDownloadProgress] = useState<{
    downloadedBytes: number;
    totalBytes: number;
  } | null>(null);
  const [modelSnapshot, setModelSnapshot] = useState<VoiceSetupSnapshot | null>(null);
  const [elapsedMs, setElapsedMs] = useState(0);
  const phaseRef = useRef<VoicePhase>("idle");
  const operationRef = useRef(0);
  const recordingStartedAtRef = useRef(0);
  const downloadModelIdRef = useRef<string | null>(null);
  const autoStopRef = useRef<(clip: VoiceWavClip | null) => void>(() => undefined);
  const completionCallbacksRef = useRef<VoiceCompletionCallbacks>({
    onTranscript,
    onRequestSubmit,
  });
  const draftOriginRef = useRef(draftOrigin);
  const localFieldKeyRef = useRef(localFieldKey);
  // Where this control's text would go now. A recording belongs to the
  // destination it started with; if that changes first, it is cancelled.
  const destinationKey = draftOrigin ? `draft:${draftOrigin.key}` : `field:${localFieldKey ?? ""}`;
  const destinationKeyRef = useRef(destinationKey);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the completion callbacks, draft origin, field key and destination refs current
  useLayoutEffect(() => {
    completionCallbacksRef.current = { onTranscript, onRequestSubmit };
    draftOriginRef.current = draftOrigin;
    localFieldKeyRef.current = localFieldKey;
    destinationKeyRef.current = destinationKey;
  });
  const recordingDestinationRef = useRef<string | null>(null);

  // Committed dictation is shown by owner key: the draft's key for composer
  // drafts (so returning to a thread shows its job), else this control alone.
  const [localOwnerKey] = useState(() => `local:${randomUUID()}`);
  const draftOwnerKey = draftOrigin ? `draft:${draftOrigin.key}` : null;
  const localJob = useVoiceJob(localOwnerKey);
  const draftJob = useVoiceJob(draftOwnerKey);
  const job = localJob ?? draftJob;
  const localJobError = useVoiceJobError(localOwnerKey);
  const draftJobError = useVoiceJobError(draftOwnerKey);
  const phase: VoicePhase = localPhase !== "idle" ? localPhase : (job?.phase ?? "idle");
  const failedOwnerKey = draftOwnerKey ?? localOwnerKey;
  const failedVoiceRecording = useFailedVoiceRecording(failedOwnerKey);

  const setPhase = useStableCallback((next: VoicePhase) => {
    if (next === "setup-prompt") setup.current?.("setup");
    phaseRef.current = next;
    setPhaseState(next);
  });

  const clearErrors = useStableCallback(() => {
    setErrorMessage(null);
    setMicrophonePermissionDenied(false);
    clearVoiceJobError(localOwnerKey);
    clearVoiceJobError(draftOriginRef.current ? `draft:${draftOriginRef.current.key}` : null);
  });

  const recorder = useVoiceRecorder({
    onTrackEnded: () => {
      const active = attempt.current;
      active?.observe("interrupted", { ...active.fields, reason: "track-ended" });
    },
    onAutoStop: (clip) => autoStopRef.current(clip),
  });
  const {
    start: startRecording,
    stop: stopRecording,
    cancel: cancelRecording,
    status: recorderStatus,
    errorKind: recorderErrorKind,
    levels: recorderLevels,
  } = recorder;

  /**
   * Hands a committed stop to the window-level job owner. Everything the job
   * needs, including where its text goes, is captured here, synchronously.
   */
  const commit = (clip: Promise<VoiceWavClip | null>, send: boolean): Promise<void> => {
    const transcriber = recordingTranscriberRef.current;
    if (!transcriber) return Promise.resolve();
    setPhase("idle");
    setErrorMessage(null);
    const origin = draftOriginRef.current;
    const fieldKey = localFieldKeyRef.current;
    const ownerKey = origin ? `draft:${origin.key}` : localOwnerKey;
    const correctionRequested =
      correctionEnabled && correctionClient !== null && environmentId !== undefined;
    const recordingEngine = recordingEngineRef.current;
    const measure = attempt.current;
    attempt.current = undefined;
    if (measure) {
      measure.start = performance.now();
      measure.fields.autoSend = send;
      measure.fields.correction = correctionRequested
        ? "unknown"
        : correctionEnabled
          ? "unavailable"
          : "disabled";
      measure.observe("committed", {
        ...measure.fields,
        elapsedMs: elapsed(recordingStartedAtRef.current),
      });
    }
    const { done } = startVoiceJob({
      measure,
      ownerKey,
      clip,
      send,
      voiceBridge: transcriber,
      engineClass: engineClassOf(recordingEngine),
      loadVocabulary,
      correction: correctionRequested ? { corrector: correctionClient, environmentId } : null,
      language: languagePreference === "auto" ? undefined : languagePreference,
      recordAnalytics: beginVoiceAnalytics(),
      messages: m,
      deliver: origin
        ? captureVoiceDraftDelivery(origin, measure)
        : (text, sendText) => {
            if (localFieldKeyRef.current !== fieldKey) return;
            routeCompletedVoiceTranscription(completionCallbacksRef, text, sendText);
          },
      fail: origin
        ? (message) =>
            reportVoiceDraftFailure(origin, message, (shown) => setVoiceJobError(ownerKey, shown))
        : (message) => setVoiceJobError(ownerKey, message),
    });
    return done;
  };

  const finishOriginal = (): void => {
    if (job?.phase === "correcting") finishVoiceJobWithOriginal(job.id);
  };

  const beginRecording = async (
    recordingEngine: RecordingEngine,
    modelId?: string,
    modelBytes?: number,
  ): Promise<void> => {
    const operation = (operationRef.current += 1);
    const notify = observation(environmentId, "dictation", dimensions);
    const engineClass = engineClassOf(recordingEngine);
    const prev = notify && previous.current?.context === notify.context ? previous.current : null;
    const fields = {
      ...dimensions,
      ...(modelBytes && modelBytes > 0
        ? {
            modelSize:
              modelBytes < 256 * 1024 ** 2 ? "small" : modelBytes < 1024 ** 3 ? "medium" : "large",
          }
        : {}),
      engineClass,
      switched: !!prev && prev.engine !== engineClass,
      recovered: !!prev?.failed && elapsed(prev.at) < 60_000,
    };
    if (phaseRef.current === "setup-prompt" || phaseRef.current === "downloading")
      setup.current?.("setup_ready", { engineClass });
    attempt.current = notify ? { observe: notify, fields, start: performance.now() } : undefined;
    if (prev && elapsed(prev.at) < 60_000) notify?.("retry", fields);
    previous.current = notify
      ? { context: notify.context, engine: engineClass, at: performance.now(), failed: false }
      : null;
    notify?.("requested", fields);
    recordingDestinationRef.current = destinationKeyRef.current;
    recordingEngineRef.current = recordingEngine;
    recordingTranscriberRef.current =
      recordingEngine === "chatgpt"
        ? chatGpt
        : recordingEngine === "cloud"
          ? cloud
          : modelId
            ? (client?.forModel?.(modelId) ?? client)
            : client;
    clearErrors();
    setElapsedMs(0);
    setPhase("requesting-permission");
    if (requestMicrophoneAccess) {
      const access = await requestMicrophoneAccess().catch(() => "unavailable" as const);
      if (operation !== operationRef.current) return;
      if (access === "denied" || access === "restricted") {
        setPhase("idle");
        failedRecording("permission-denied");
        setMicrophonePermissionDenied(access === "denied");
        setErrorMessage(
          describeMicrophoneAccessRefusal(access, window.desktopBridge?.getClientPlatform?.(), m),
        );
        recordAnalytics({
          name: "voice.recording.failed",
          properties: {
            voiceSchemaVersion: 2,
            engineClass: engineClassOf(recordingEngine),
            failureClass: "permission",
            stage: "recording",
          },
        });
        return;
      }
    }
    const started = await startRecording();
    if (operation !== operationRef.current) {
      cancelRecording();
      return;
    }
    if (!started) return;
    const active = attempt.current;
    active?.observe("recording", { ...active.fields, elapsedMs: elapsed(active.start) });
    recordingStartedAtRef.current = performance.now();
    // Only a recording that really started replaces the one kept for a retry.
    discardFailedVoiceRecording(failedOwnerKey);
    setPhase("recording");
  };

  const activate = async (): Promise<void> => {
    if (engine === "off") return;
    setup.current = observation(environmentId, "dictation", dimensions);
    setup.current?.("activated", {
      engineClass: engine === "auto" ? "auto" : engineClassOf(engine),
    });
    if (engine === "cloud") {
      clearErrors();
      if (cloud) await beginRecording("cloud");
      else {
        setup.current?.("unavailable");
        setErrorMessage(m(msg("The selected cloud speech engine is unavailable.")));
      }
      return;
    }
    // ChatGPT needs no model on this computer, only a provider's ChatGPT sign-in.
    if (engine === "chatgpt") {
      clearErrors();
      if (chatGpt) await beginRecording("chatgpt");
      else {
        setup.current?.("unavailable");
        setErrorMessage(chatGptUnavailableMessage);
      }
      return;
    }
    if (!client) {
      setup.current?.("unavailable");
      setErrorMessage(m(msg("The local speech engine is unavailable on this computer.")));
      return;
    }
    const operation = (operationRef.current += 1);
    clearErrors();
    // Not chosen yet: with a ChatGPT sign-in, the choices open with ChatGPT first, including a local
    // model that is already set up, and nothing leaves this computer until ChatGPT is chosen.
    // Without one, this computer dictates as it always has.
    const offerChatGpt = engine === "auto" && chatGpt !== null;
    setChatGptOffered(offerChatGpt);
    let state: VoiceSetupSnapshot | null;
    try {
      state = await client.getModelsState();
      setModelSnapshot(state);
      if (operation !== operationRef.current) return;
    } catch (error) {
      if (operation !== operationRef.current) return;
      if (!offerChatGpt) {
        setup.current?.("setup_failed");
        setErrorMessage(describeVoiceError(error, m));
        return;
      }
      state = null;
      setModelSnapshot(null);
    }
    const selectedModelId = state?.selectedModelId;
    const selectedModel = state?.models.find((model) => model.id === selectedModelId);
    if (offerChatGpt) setPhase("setup-prompt");
    else if (selectedModel?.state.state === "ready")
      await beginRecording("local", selectedModel.id, selectedModel.byteSize);
    else if (state && !state.runtimeAvailable) {
      setup.current?.("unavailable");
      setErrorMessage(state.runtimeMessage ?? m(msg("Offline voice is unavailable.")));
    } else {
      setPhase("setup-prompt");
    }
  };

  const chooseChatGpt = async (): Promise<void> => {
    if (!client) return;
    onEngineChosen?.("chatgpt");
    if (chatGpt) {
      await beginRecording("chatgpt");
      return;
    }
    // The sign-in ended while the prompt was open; the choice stands and asks for it again.
    operationRef.current += 1;
    setPhase("idle");
    setup.current?.("setup_failed");
    setErrorMessage(chatGptUnavailableMessage);
  };

  const setupModel = async (requestedModelId?: string): Promise<void> => {
    if (!client) return;
    // Picking a local model where ChatGPT was offered chooses this computer, once it is set up.
    const choosesLocal = phaseRef.current === "setup-prompt" && chatGptOfferedState;
    // A model already on this computer is only selected; there is nothing to download.
    if (
      requestedModelId !== undefined &&
      modelSnapshot?.models.find((model) => model.id === requestedModelId)?.state.state === "ready"
    ) {
      const operation = (operationRef.current += 1);
      clearErrors();
      try {
        if (modelSnapshot.selectedModelId !== requestedModelId)
          setModelSnapshot(await client.selectModel({ modelId: requestedModelId }));
      } catch (error) {
        if (operation !== operationRef.current) return;
        setPhase("idle");
        setup.current?.("setup_failed");
        setErrorMessage(describeVoiceError(error, m));
        return;
      }
      if (operation !== operationRef.current) return;
      if (choosesLocal) onEngineChosen?.("local");
      await beginRecording(
        "local",
        requestedModelId,
        modelSnapshot.models.find((model) => model.id === requestedModelId)?.byteSize,
      );
      return;
    }
    const operation = (operationRef.current += 1);
    clearErrors();
    setDownloadProgress(null);
    setPhase("downloading");
    let modelId: string | null = null;
    let unsubscribe: () => void = () => undefined;
    let operationFailure: { error: unknown } | null = null;
    try {
      completeOperation: {
        try {
          const snapshot = modelSnapshot ?? (await client.getModelsState());
          if (operation !== operationRef.current) break completeOperation;
          setModelSnapshot(snapshot);
          modelId =
            requestedModelId ?? snapshot.recommendation?.modelId ?? snapshot.models[0]?.id ?? null;
          if (!modelId) {
            setup.current?.("setup_failed");
            setPhase("idle");
            setErrorMessage(modelSetupFailedMessage(m));
            break completeOperation;
          }
          downloadModelIdRef.current = modelId;
          unsubscribe = client.onModelDownloadProgress(setDownloadProgress);
          const nextSnapshot = await client.downloadModel({ modelId, selectOnSuccess: true });
          setModelSnapshot(nextSnapshot);
          if (operation !== operationRef.current) break completeOperation;
          const state = nextSnapshot.models.find((model) => model.id === modelId)?.state;
          if (state?.state === "ready") {
            if (choosesLocal) onEngineChosen?.("local");
            await beginRecording(
              "local",
              modelId,
              nextSnapshot.models.find((model) => model.id === modelId)?.byteSize,
            );
          } else {
            setPhase("idle");
            setup.current?.("setup_failed");
            setErrorMessage(
              state?.state === "error" || state?.state === "unavailable"
                ? state.message
                : modelSetupFailedMessage(m),
            );
          }
        } catch (error) {
          if (operation !== operationRef.current) break completeOperation;
          setPhase("idle");
          setup.current?.("setup_failed");
          setErrorMessage(describeVoiceError(error, m));
        }
      }
    } catch (error) {
      operationFailure = { error };
    }

    unsubscribe();
    if (downloadModelIdRef.current === modelId) downloadModelIdRef.current = null;
    if (operation === operationRef.current) setDownloadProgress(null);

    if (operationFailure !== null) throw operationFailure.error;
  };

  /**
   * Transcribes the kept recording with the engine chosen now, so switching engines in Settings is
   * a way out. It only inserts: the draft may have changed since the original Send.
   */
  const retry = async (): Promise<void> => {
    if (!failedVoiceRecording || phaseRef.current !== "idle") return;
    const { clip, engineClass } = failedVoiceRecording;
    const retryEngine: RecordingEngine =
      engine === "chatgpt" || engine === "cloud" ? engine : "local";
    const operation = (operationRef.current += 1);
    const destination = destinationKeyRef.current;
    clearErrors();
    let transcriber = retryEngine === "chatgpt" ? chatGpt : cloud;
    let unavailable =
      retryEngine === "chatgpt"
        ? chatGptUnavailableMessage
        : m(msg("The selected cloud speech engine is unavailable."));
    if (retryEngine === "local") {
      transcriber = null;
      unavailable = m(msg("The local speech engine is unavailable on this computer."));
      try {
        const state = await client?.getModelsState();
        const model = state?.models.find(({ id }) => id === state.selectedModelId);
        if (client && model?.state.state === "ready")
          transcriber = client.forModel?.(model.id) ?? client;
        else if (state?.runtimeAvailable)
          unavailable = m(msg("Download a speech model in Settings, then retry."));
      } catch (error) {
        unavailable = describeVoiceError(error, m);
      }
      // The microphone, another retry, a different draft or a discard came first.
      if (
        operation !== operationRef.current ||
        destination !== destinationKeyRef.current ||
        readFailedVoiceRecording(failedOwnerKey) !== failedVoiceRecording
      )
        return;
    }
    if (!transcriber) {
      setErrorMessage(unavailable);
      return;
    }
    const notify = observation(environmentId, "dictation", dimensions);
    const fields = {
      ...dimensions,
      engineClass: engineClassOf(retryEngine),
      switched: engineClassOf(retryEngine) !== engineClass,
      recovered: true,
    };
    notify?.("retry", fields);
    attempt.current = notify ? { observe: notify, fields, start: performance.now() } : undefined;
    recordingEngineRef.current = retryEngine;
    recordingTranscriberRef.current = transcriber;
    recordingStartedAtRef.current = performance.now() - clip.durationMs;
    await commit(Promise.resolve(clip), false);
  };

  const stop = (send: boolean): Promise<void> => {
    if (
      phaseRef.current !== "recording" ||
      performance.now() - recordingStartedAtRef.current < ARM_DELAY_MS
    ) {
      return Promise.resolve();
    }
    // A recording whose destination changed is being cancelled, not committed.
    if (recordingDestinationRef.current !== destinationKeyRef.current) return Promise.resolve();
    operationRef.current += 1;
    // Starts the recorder's final flush and commits it in the same task, so
    // leaving the thread right after the click cannot drop the dictation.
    return commit(stopRecording(), send);
  };

  const cancel = async (): Promise<void> => {
    const cancelledPhase = phaseRef.current;
    if (cancelledPhase === "downloading" || cancelledPhase === "setup-prompt")
      setup.current?.("dismissed");
    const active = attempt.current;
    attempt.current = undefined;
    active?.observe("cancelled", {
      ...active.fields,
      reason: "recording",
      elapsedMs: elapsed(active.start),
    });
    const operation = (operationRef.current += 1);
    const downloadingModelId = downloadModelIdRef.current;
    const cancelDownload =
      phaseRef.current === "downloading" && downloadingModelId !== null
        ? client
            ?.cancelModelDownload({
              modelId: downloadingModelId,
            })
            .catch(() => undefined)
        : undefined;
    const cancelJob = cancelledPhase === "idle" && job ? cancelVoiceJob(job.id) : undefined;
    phaseRef.current = "idle";
    await Promise.all([cancelRecording(), cancelDownload, cancelJob]);
    if (operation !== operationRef.current) return;
    if (cancelledPhase === "recording") {
      recordAnalytics({
        name: "voice.recording.cancelled",
        properties: { voiceSchemaVersion: 2, stage: cancelledPhase },
      });
    }
    setElapsedMs(0);
    clearErrors();
    setPhase("idle");
  };

  const dismissSetup = () => {
    setup.current?.("dismissed");
    operationRef.current += 1;
    clearErrors();
    setPhase("idle");
  };

  const handleAutoStop = (clip: VoiceWavClip | null) => {
    if (phaseRef.current !== "recording") return;
    if (recordingDestinationRef.current !== destinationKeyRef.current) return;
    operationRef.current += 1;
    void commit(Promise.resolve(clip), false);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps autoStopRef holding the latest auto-stop handler
  useLayoutEffect(() => {
    autoStopRef.current = handleAutoStop;
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- dispatches recorder errors into the controller and records analytics
  useEffect(() => {
    if (recorderStatus !== "error" || !recorderErrorKind) return;
    failedRecording(recorderErrorKind);
    phaseRef.current = "idle";
    dispatchController({
      type: "recorder-error",
      kind: recorderErrorKind,
      message: describeVoiceRecorderError(recorderErrorKind, m),
    });
    recordAnalytics({
      name: "voice.recording.failed",
      properties: {
        voiceSchemaVersion: 2,
        stage: "recording",
        engineClass: engineClassOf(recordingEngineRef.current),
        failureClass: recorderErrorKind === "permission-denied" ? "permission" : "audio",
      },
    });
  }, [failedRecording, m, recordAnalytics, recorderErrorKind, recorderStatus]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- advances the elapsed-time display on an interval while recording
  useEffect(() => {
    if (phase !== "recording") return;
    const startedAt = Date.now();
    const interval = setInterval(() => setElapsedMs(Date.now() - startedAt), 250);
    return () => clearInterval(interval);
  }, [phase]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for Enter and Escape on document while recording
  useEffect(() => {
    if (phase !== "recording") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      if (event.key === "Enter") {
        event.preventDefault();
        event.stopPropagation();
        void stop(false);
      } else if (event.key === "Escape" && !escapeHandledByShortcut) {
        // Citation comments have no shortcut. In chat, T3 may have left Escape to an open layer.
        event.preventDefault();
        event.stopPropagation();
        void cancel();
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [cancel, escapeHandledByShortcut, phase, stop]);

  // A question appearing, changing or closing, or the draft changing, ends a
  // recording or permission request that started for another destination.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels an in-flight recording whose destination no longer matches
  useEffect(() => {
    const phase = phaseRef.current;
    if (phase !== "recording" && phase !== "requesting-permission") return;
    if (recordingDestinationRef.current !== destinationKey) void cancel();
  }, [cancel, destinationKey]);

  // Local dictation belongs to the field it started in, such as one question's
  // answer; a different or closed field ends it rather than receiving its text.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels this owner's voice jobs when the target field closes
  useEffect(() => {
    if (localFieldKey === null) return undefined;
    return () => {
      cancelVoiceJobsForOwner(localOwnerKey);
      discardFailedVoiceRecording(localOwnerKey);
    };
  }, [localFieldKey, localOwnerKey]);

  // Unmounting ends what this control still owns: an unfinished recording or
  // permission request, and local (non-draft) dictation. A dictation committed
  // to a composer draft belongs to its job and keeps going.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels recording and this owner's voice jobs on unmount
  useEffect(
    () => () => {
      operationRef.current += 1;
      const active = attempt.current;
      active?.observe("interrupted", { ...active.fields, reason: "unmounted" });
      attempt.current = undefined;
      phaseRef.current = "idle";
      void cancelRecording();
      cancelVoiceJobsForOwner(localOwnerKey);
      clearVoiceJobError(localOwnerKey);
      discardFailedVoiceRecording(localOwnerKey);
    },
    [cancelRecording, localOwnerKey],
  );

  return {
    phase,
    waitingForWorker: job?.waiting ?? false,
    levels: recorderLevels,
    elapsedMs,
    errorMessage: errorMessage ?? localJobError ?? draftJobError,
    microphonePermissionDenied,
    downloadPercent: percent(downloadProgress),
    modelSnapshot,
    chatGptOffered: phase === "setup-prompt" && chatGptOfferedState,
    activate,
    chooseChatGpt,
    setupModel,
    dismissSetup,
    stop,
    cancel,
    useOriginal: finishOriginal,
    retry: failedVoiceRecording && phase === "idle" ? retry : null,
  };
}
