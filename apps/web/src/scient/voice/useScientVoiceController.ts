import type { DictationVocabulary } from "@t3tools/contracts/transcriptionWords";
import { useStableCallback } from "~/hooks/useStableCallback";
import { msg, useMessages } from "gt-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { VoiceLanguagePreference } from "@t3tools/contracts/voice";

import type { MessageResolver } from "../../i18n/messages.ts";
import { randomUUID } from "../../lib/utils.ts";

import { SIGN_IN_TO_DICTATE_MESSAGE } from "./chatGptDictation.ts";
import type { DictationEngine } from "./dictationEngine.ts";
import type { VoiceSetupClient, VoiceSetupSnapshot } from "./voiceClient.ts";
import { captureVoiceDraftDelivery, type VoiceDraftOrigin } from "./voiceDraftDelivery.ts";
import {
  describeVoiceError,
  voiceErrorKind,
  type VoiceErrorKind,
} from "./voiceErrorPresentation.ts";
import {
  cancelVoiceJob,
  cancelVoiceJobsForOwner,
  clearVoiceJobError,
  discardFailedVoiceRecording,
  finishVoiceJobWithOriginal,
  setVoiceJobError,
  setVoiceJobSend,
  readFailedVoiceRecording,
  takeHeardVoiceText,
  useFailedVoiceRecording,
  useVoiceJob,
  useVoiceJobError,
  type VoiceJobTranscriber,
} from "./voiceProcessing.ts";
import type { VoiceRecorderErrorKind } from "./voiceRecorder.ts";
import {
  abandonVoiceRecording,
  cancelVoiceRecording,
  claimVoiceRecording,
  commitVoiceAudio,
  commitVoiceRecording,
  openVoiceRecording,
  presentVoiceRecording,
  readVoiceRecording,
  updateVoiceRecordingConfig,
  useVoiceRecording,
  type VoiceRecordingConfig,
} from "./voiceRecording.ts";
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

interface VoiceControllerOptions {
  readonly client: VoiceSetupClient | null;
  readonly requestMicrophoneAccess?: VoiceSetupClient["requestMicrophoneAccess"];
  readonly correctionClient?: VoiceTranscriptCorrectionClient | null;
  readonly correctionEnabled?: boolean;
  readonly correctionStillEnabled?: () => boolean;
  readonly languagePreference?: VoiceLanguagePreference;
  /**
   * Who transcribes. ChatGPT needs `chatGpt`, a provider signed in to ChatGPT. `auto` offers
   * ChatGPT beside the local models when a sign-in exists, and otherwise dictates locally.
   */
  readonly engine?: DictationEngine;
  readonly loadVocabulary?: () => Promise<DictationVocabulary>;
  readonly cloud?: VoiceJobTranscriber | null;
  readonly apple?: VoiceJobTranscriber | null;
  readonly chatGpt?: VoiceJobTranscriber | null;
  /** Why ChatGPT can't dictate while `chatGpt` is null: a missing sign-in, or an old agent. */
  readonly chatGptUnavailableMessage?: string;
  readonly chatGptUnavailableKind?: VoiceErrorKind;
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
  /** Whether Enter during a recording belongs to dictation rather than to what has the focus. */
  readonly takesEnter?: (event: KeyboardEvent) => boolean;
  /** Shows provisional text while recording, where the engine can. */
  readonly liveText?: boolean;
  /** False while the control is mounted but off screen; the away indicator stands in for it. */
  readonly presented?: boolean;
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
  /** Whose dictation this control shows: its draft's, or its own field's. */
  readonly ownerKey: string;
  readonly waitingForWorker: boolean;
  readonly sendWhenReady: boolean | null;
  readonly setSendWhenReady: (send: boolean) => void;
  /** This control's recording; its levels and time are read by this id. */
  readonly recordingId: string | null;
  /** `performance.now()` when the microphone opened. */
  readonly startedAt: number;
  /** Another dictation holds the microphone. */
  readonly busyElsewhere: boolean;
  readonly errorMessage: string | null;
  readonly errorKind: VoiceErrorKind | null;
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
  /** The words a partly failed recording did yield; empty when there are none. */
  readonly heardText: string;
  /** Inserts those words. The audio that failed stays for a retry. */
  insertHeardText: () => void;
  clearError: () => void;
  /** Also drops the recording kept for a retry. */
  discardFailure: () => void;
  /** Ends the recording this control started last, whichever draft it shows now. */
  readonly startedRecording: {
    readonly stop: () => Promise<void>;
    readonly cancel: () => void;
  };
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

type RecordingEngine = Exclude<DictationEngine, "auto" | "off">;

const engineClassOf = (engine: RecordingEngine) =>
  engine === "chatgpt" ? "chatgpt" : engine === "local" ? "local-whisper" : "other";

/** A plain field's recording ends with the field; a draft's goes on. */
function endLocalRecording(ownerKey: string): void {
  const recording = readVoiceRecording();
  if (recording?.ownerKey === ownerKey) void cancelVoiceRecording(recording.id);
}

export function useScientVoiceController({
  client,
  requestMicrophoneAccess: requestMicrophoneAccessOption,
  correctionClient = null,
  correctionEnabled = false,
  correctionStillEnabled,
  languagePreference = "auto",
  engine = "local",
  loadVocabulary,
  chatGpt = null,
  cloud = null,
  apple = null,
  chatGptUnavailableMessage = SIGN_IN_TO_DICTATE_MESSAGE,
  chatGptUnavailableKind = "sign-in",
  onEngineChosen,
  environmentId,
  draftOrigin = null,
  localFieldKey = null,
  escapeHandledByShortcut = false,
  takesEnter = () => true,
  liveText = false,
  presented = true,
  onTranscript,
  onRequestSubmit,
}: VoiceControllerOptions): ScientVoiceController {
  // Stable: committed jobs and callbacks outlive this render and read the current language.
  const m = useStableCallback(useMessages());
  // Not a parameter default: React Compiler cannot reorder a default that reads another parameter.
  const requestMicrophoneAccess = requestMicrophoneAccessOption ?? client?.requestMicrophoneAccess;
  const recordAnalytics = useStableCallback(useRecordScientAnalytics());
  const [chatGptOfferedState, setChatGptOffered] = useState(false);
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
  const failedRecording = useStableCallback((measure: Dictation | undefined, reason: string) => {
    if (!measure) return;
    measure.observe("mic_failed", { ...measure.fields, reason, elapsedMs: elapsed(measure.start) });
    if (previous.current) previous.current.failed = true;
  });
  const beginVoiceAnalytics = useBeginVoiceAnalytics(environmentId);
  // Model setup only; the recording and its job live in their own stores.
  const [localPhase, setLocalPhase] = useState<"idle" | "setup-prompt" | "downloading">("idle");
  const [downloadProgress, setDownloadProgress] = useState<{
    downloadedBytes: number;
    totalBytes: number;
  } | null>(null);
  const [modelSnapshot, setModelSnapshot] = useState<VoiceSetupSnapshot | null>(null);
  const localPhaseRef = useRef<typeof localPhase>("idle");
  const operationRef = useRef(0);
  const startedRecordingIdRef = useRef<string | null>(null);
  const downloadModelIdRef = useRef<string | null>(null);
  const completionCallbacksRef = useRef<VoiceCompletionCallbacks>({
    onTranscript,
    onRequestSubmit,
  });
  const localFieldKeyRef = useRef(localFieldKey);
  // Where this control's text would go now.
  const destinationKey = draftOrigin ? `draft:${draftOrigin.key}` : `field:${localFieldKey ?? ""}`;
  const destinationKeyRef = useRef(destinationKey);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the completion callbacks, field key and destination refs current
  useLayoutEffect(() => {
    completionCallbacksRef.current = { onTranscript, onRequestSubmit };
    localFieldKeyRef.current = localFieldKey;
    destinationKeyRef.current = destinationKey;
  });

  // Committed dictation is shown by owner key: the draft's key for composer
  // drafts (so returning to a thread shows its job), else this control alone.
  const [localOwnerKey] = useState(() => `local:${randomUUID()}`);
  const draftOwnerKey = draftOrigin ? `draft:${draftOrigin.key}` : null;
  const localJob = useVoiceJob(localOwnerKey);
  const draftJob = useVoiceJob(draftOwnerKey);
  const job = localJob ?? draftJob;
  const ownerKey = draftOwnerKey ?? localOwnerKey;
  const failure = useVoiceJobError(ownerKey);
  const failedVoiceRecording = useFailedVoiceRecording(ownerKey);
  const recording = useVoiceRecording();
  const ownRecording = recording?.ownerKey === ownerKey ? recording : null;
  const phase: VoicePhase =
    localPhase !== "idle" ? localPhase : (ownRecording?.phase ?? job?.phase ?? "idle");

  const setPhase = useStableCallback((next: typeof localPhase) => {
    if (next === "setup-prompt") setup.current?.("setup");
    localPhaseRef.current = next;
    setLocalPhase(next);
  });
  const setError = (message: string, kind: VoiceErrorKind = "other") =>
    setVoiceJobError(ownerKey, message, kind);
  const clearErrors = () => clearVoiceJobError(ownerKey);

  const correctionRequested =
    correctionEnabled && correctionClient !== null && environmentId !== undefined;
  const recordingConfig = (): VoiceRecordingConfig => ({
    origin: draftOrigin,
    local: draftOrigin
      ? null
      : {
          deliver: (text, send) => {
            if (localFieldKeyRef.current !== localFieldKey) return;
            routeCompletedVoiceTranscription(completionCallbacksRef, text, send);
          },
          fail: (message, kind) => setVoiceJobError(localOwnerKey, message, kind),
        },
    correction: correctionRequested
      ? {
          corrector: correctionClient,
          environmentId,
          ...(correctionStillEnabled ? { stillEnabled: correctionStillEnabled } : {}),
        }
      : null,
    correctionField: correctionRequested
      ? "unknown"
      : correctionEnabled
        ? "unavailable"
        : "disabled",
    language: languagePreference === "auto" ? undefined : languagePreference,
    loadVocabulary,
    beginAnalytics: () => beginVoiceAnalytics(),
    recordAnalytics,
    messages: m,
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a commit from anywhere uses what this control showed last
  useLayoutEffect(() => {
    if (ownRecording) updateVoiceRecordingConfig(ownerKey, recordingConfig());
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the away indicator that this draft's dictation is on screen
  useEffect(
    () => (draftOwnerKey && presented ? presentVoiceRecording(draftOwnerKey) : undefined),
    [draftOwnerKey, presented],
  );

  const finishOriginal = (): void => {
    if (job?.phase === "correcting") finishVoiceJobWithOriginal(job.id);
  };

  /** Engines that need no model from this computer's catalog, and what to say while one is missing. */
  const elsewhere = {
    chatgpt: {
      transcriber: chatGpt,
      unavailable: chatGptUnavailableMessage,
      kind: chatGptUnavailableKind,
    },
    cloud: {
      transcriber: cloud,
      unavailable: m(msg("The selected cloud speech engine is unavailable.")),
      kind: "settings",
    },
    apple: {
      transcriber: apple,
      unavailable: m(msg("Apple Speech isn't available on this Mac.")),
      kind: "settings",
    },
  } as const;

  const beginRecording = async (
    recordingEngine: RecordingEngine,
    modelId?: string,
    modelBytes?: number,
  ): Promise<void> => {
    operationRef.current += 1;
    // Setup took long enough for this control to show another draft or question.
    if (destinationKeyRef.current !== destinationKey) {
      setPhase("idle");
      return;
    }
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
    if (localPhaseRef.current !== "idle") setup.current?.("setup_ready", { engineClass });
    const measure = notify ? { observe: notify, fields, start: performance.now() } : undefined;
    if (prev && elapsed(prev.at) < 60_000) notify?.("retry", fields);
    previous.current = notify
      ? { context: notify.context, engine: engineClass, at: performance.now(), failed: false }
      : null;
    notify?.("requested", fields);
    const transcriber =
      recordingEngine === "local"
        ? modelId
          ? (client?.forModel?.(modelId) ?? client)
          : client
        : elsewhere[recordingEngine].transcriber;
    clearErrors();
    setPhase("idle");
    if (!transcriber) return;
    const id = claimVoiceRecording({
      ownerKey,
      config: recordingConfig(),
      transcriber,
      engineClass,
      measure,
      liveText,
    });
    if (id === null) return;
    startedRecordingIdRef.current = id;
    const recordFailure = (failureClass: "permission" | "audio") =>
      recordAnalytics({
        name: "voice.recording.failed",
        properties: { voiceSchemaVersion: 2, engineClass, failureClass, stage: "recording" },
      });
    if (requestMicrophoneAccess) {
      const access = await requestMicrophoneAccess().catch(() => "unavailable" as const);
      if (readVoiceRecording()?.id !== id) return;
      if (access === "denied" || access === "restricted") {
        abandonVoiceRecording(id);
        failedRecording(measure, "permission-denied");
        setError(
          describeMicrophoneAccessRefusal(access, window.desktopBridge?.getClientPlatform?.(), m),
          access === "denied" ? "microphone" : "other",
        );
        recordFailure("permission");
        return;
      }
    }
    const outcome = await openVoiceRecording(id);
    if (outcome === "cancelled") return;
    if (outcome !== "recording") {
      failedRecording(measure, outcome);
      setError(
        describeVoiceRecorderError(outcome, m),
        outcome === "permission-denied" ? "microphone" : "other",
      );
      recordFailure(outcome === "permission-denied" ? "permission" : "audio");
      return;
    }
    // Only a recording that really started replaces the one kept for a retry.
    discardFailedVoiceRecording(ownerKey);
  };

  const activate = async (): Promise<void> => {
    if (engine === "off") return;
    // A second press ends the recording and inserts it. Another draft's keeps the microphone.
    if (readVoiceRecording()) return stop(false);
    setup.current = observation(environmentId, "dictation", dimensions);
    setup.current?.("activated", {
      engineClass: engine === "auto" ? "auto" : engineClassOf(engine),
    });
    if (engine !== "local" && engine !== "auto") {
      const { transcriber, unavailable, kind } = elsewhere[engine];
      clearErrors();
      if (transcriber) await beginRecording(engine);
      else {
        setup.current?.("unavailable");
        setError(unavailable, kind);
      }
      return;
    }
    if (!client) {
      setup.current?.("unavailable");
      setError(m(msg("The local speech engine is unavailable on this computer.")), "settings");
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
        setError(describeVoiceError(error, m), voiceErrorKind(error));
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
      setError(state.runtimeMessage ?? m(msg("Offline voice is unavailable.")), "settings");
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
    setError(chatGptUnavailableMessage, chatGptUnavailableKind);
  };

  const setupModel = async (requestedModelId?: string): Promise<void> => {
    if (!client) return;
    // Picking a local model where ChatGPT was offered chooses this computer, once it is set up.
    const choosesLocal = localPhaseRef.current === "setup-prompt" && chatGptOfferedState;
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
        setError(describeVoiceError(error, m), voiceErrorKind(error));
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
            setError(modelSetupFailedMessage(m));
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
            setError(
              state?.state === "error" || state?.state === "unavailable"
                ? state.message
                : modelSetupFailedMessage(m),
            );
          }
        } catch (error) {
          if (operation !== operationRef.current) break completeOperation;
          setPhase("idle");
          setup.current?.("setup_failed");
          setError(describeVoiceError(error, m), voiceErrorKind(error));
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
    if (!failedVoiceRecording || phase !== "idle") return;
    const { pieces, engineClass } = failedVoiceRecording;
    const retryEngine: RecordingEngine = engine === "auto" || engine === "off" ? "local" : engine;
    const operation = (operationRef.current += 1);
    const destination = destinationKeyRef.current;
    clearErrors();
    let transcriber: VoiceJobTranscriber | null = null;
    let unavailable = "";
    let unavailableKind: VoiceErrorKind = "settings";
    if (retryEngine !== "local")
      ({ transcriber, unavailable, kind: unavailableKind } = elsewhere[retryEngine]);
    else {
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
        unavailableKind = voiceErrorKind(error);
      }
      // The microphone, another retry, a different draft or a discard came first.
      if (
        operation !== operationRef.current ||
        destination !== destinationKeyRef.current ||
        readFailedVoiceRecording(ownerKey) !== failedVoiceRecording
      )
        return;
    }
    if (!transcriber) {
      setError(unavailable, unavailableKind);
      return;
    }
    const notify = observation(environmentId, "dictation", dimensions);
    const fields = {
      ...dimensions,
      engineClass: engineClassOf(retryEngine),
      switched: engineClassOf(retryEngine) !== engineClass,
      recovered: true,
      autoSend: false,
      correction: recordingConfig().correctionField,
    };
    notify?.("retry", fields);
    const measure = notify ? { observe: notify, fields, start: performance.now() } : undefined;
    const config = recordingConfig();
    if (measure) {
      measure.observe("committed", { ...measure.fields, elapsedMs: pieces.durationMs });
    }
    await commitVoiceAudio({
      ownerKey,
      config,
      clip: Promise.resolve(null),
      retry: true,
      pieces,
      send: false,
      measure,
      transcriber,
      engineClass: engineClassOf(retryEngine),
    });
  };

  const stop = (send: boolean): Promise<void> => {
    const current = readVoiceRecording();
    return current?.ownerKey === ownerKey
      ? commitVoiceRecording(current.id, send)
      : Promise.resolve();
  };

  const cancel = async (): Promise<void> => {
    const cancelledPhase = localPhaseRef.current;
    if (cancelledPhase !== "idle") setup.current?.("dismissed");
    operationRef.current += 1;
    const downloadingModelId = downloadModelIdRef.current;
    const cancelDownload =
      cancelledPhase === "downloading" && downloadingModelId !== null
        ? client?.cancelModelDownload({ modelId: downloadingModelId }).catch(() => undefined)
        : undefined;
    const current = readVoiceRecording();
    const own = current?.ownerKey === ownerKey ? current : null;
    const cancelRecording = own ? cancelVoiceRecording(own.id) : undefined;
    const cancelJob = cancelledPhase === "idle" && !own && job ? cancelVoiceJob(job.id) : undefined;
    clearErrors();
    setPhase("idle");
    await Promise.all([cancelRecording, cancelDownload, cancelJob]);
  };

  const dismissSetup = () => {
    setup.current?.("dismissed");
    operationRef.current += 1;
    clearErrors();
    setPhase("idle");
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for Enter and Escape on document while recording
  useEffect(() => {
    if (phase !== "recording") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === "Enter") {
        if (event.shiftKey || !presented || !takesEnter(event)) return;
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
  }, [cancel, escapeHandledByShortcut, phase, presented, stop, takesEnter]);

  // Local dictation belongs to the field it started in, such as one question's
  // answer; a different or closed field ends it rather than receiving its text.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels this owner's voice jobs when the target field closes
  useEffect(() => {
    if (localFieldKey === null) return undefined;
    return () => {
      endLocalRecording(localOwnerKey);
      cancelVoiceJobsForOwner(localOwnerKey);
      discardFailedVoiceRecording(localOwnerKey);
    };
  }, [localFieldKey, localOwnerKey]);

  // Unmounting ends local (non-draft) dictation. A dictation for a composer draft keeps going.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels recording and this owner's voice jobs on unmount
  useEffect(
    () => () => {
      operationRef.current += 1;
      endLocalRecording(localOwnerKey);
      cancelVoiceJobsForOwner(localOwnerKey);
      clearVoiceJobError(localOwnerKey);
      discardFailedVoiceRecording(localOwnerKey);
    },
    [localOwnerKey],
  );

  const insertHeardText = () => {
    const text = takeHeardVoiceText(ownerKey);
    if (!text) return;
    if (draftOrigin) captureVoiceDraftDelivery(draftOrigin)(text, false);
    else routeCompletedVoiceTranscription(completionCallbacksRef, text, false);
  };

  return {
    phase,
    ownerKey,
    waitingForWorker: job?.waiting ?? false,
    sendWhenReady: job?.sendWhenReady ?? null,
    setSendWhenReady: (send) => {
      if (job) setVoiceJobSend(job.id, send);
    },
    recordingId: ownRecording?.id ?? null,
    startedAt: ownRecording?.startedAt ?? 0,
    busyElsewhere: recording !== null && !ownRecording,
    errorMessage: phase === "idle" ? (failure?.message ?? null) : null,
    errorKind: phase === "idle" ? (failure?.kind ?? null) : null,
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
    heardText: failedVoiceRecording && phase === "idle" ? failedVoiceRecording.heardText : "",
    insertHeardText,
    clearError: clearErrors,
    discardFailure: () => {
      clearErrors();
      discardFailedVoiceRecording(ownerKey);
    },
    startedRecording: {
      stop: () =>
        startedRecordingIdRef.current === null
          ? Promise.resolve()
          : commitVoiceRecording(startedRecordingIdRef.current, false, "release"),
      cancel: () => {
        if (startedRecordingIdRef.current === null) void cancel();
        else void cancelVoiceRecording(startedRecordingIdRef.current);
      },
    },
  };
}
