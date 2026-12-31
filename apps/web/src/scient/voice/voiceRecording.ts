// The one dictation being recorded. It lives outside React: a recording for a composer draft goes
// on while another thread is open and still commits to the draft it was started in. A recording for
// a plain field ends with that field.

import { useSyncExternalStore } from "react";

import { randomUUID } from "../../lib/utils.ts";
import { elapsed } from "../analytics/experience";
import type { Dictation } from "./dictationMeasure";
import {
  captureVoiceDraftDelivery,
  reportVoiceDraftFailure,
  type VoiceDraftOrigin,
} from "./voiceDraftDelivery.ts";
import { VoiceLiveText, type OpenVoiceLiveStream } from "./voiceLiveText.ts";
import { VoicePieces } from "./voicePieces.ts";
import {
  setVoiceJobError,
  startVoiceJob,
  voiceDraftChanges,
  type VoiceJobInput,
  type VoiceJobTranscriber,
} from "./voiceProcessing.ts";
import { createVoiceRecorder, type VoiceRecorderErrorKind } from "./voiceRecorder.ts";
import { VOICE_WAVEFORM_LEVEL_COUNT } from "./voiceWaveform.ts";

/** A press this soon after recording starts is part of the one that started it. */
const ARM_DELAY_MS = 250;

/** What a commit needs. The control that shows the recording keeps it current. */
export interface VoiceRecordingConfig {
  readonly origin: VoiceDraftOrigin | null;
  /** Where a recording without an origin goes. */
  readonly local: Pick<VoiceJobInput, "deliver" | "fail"> | null;
  readonly correction: VoiceJobInput["correction"];
  readonly correctionField: "unknown" | "unavailable" | "disabled";
  readonly language: VoiceJobInput["language"];
  readonly loadVocabulary: VoiceJobInput["loadVocabulary"];
  readonly beginAnalytics: () => VoiceJobInput["recordAnalytics"];
  readonly recordAnalytics: VoiceJobInput["recordAnalytics"];
  readonly messages: VoiceJobInput["messages"];
}

export interface VoiceRecordingView {
  readonly id: string;
  readonly ownerKey: string;
  readonly phase: "requesting-permission" | "recording";
  /** `performance.now()` when the microphone opened. */
  readonly startedAt: number;
  readonly origin: VoiceDraftOrigin | null;
}

interface VoiceRecording {
  view: VoiceRecordingView;
  config: VoiceRecordingConfig;
  readonly transcriber: VoiceJobTranscriber;
  readonly engineClass: VoiceJobInput["engineClass"];
  readonly measure: Dictation | undefined;
  readonly openLive: OpenVoiceLiveStream | undefined;
  readonly recorder: ReturnType<typeof createVoiceRecorder>;
  readonly pieces: VoicePieces;
  live: VoiceLiveText | null;
}

let active: VoiceRecording | null = null;
let view: VoiceRecordingView | null = null;
let levels: readonly number[] = [];
/** Provisional text by owner. It stays through the transcription that replaces it. */
const liveTexts = new Map<string, string>();
const listeners = new Set<() => void>();
const activityListeners = new Set<() => void>();
let pendingLevels: number[] = [];
let levelsFrame: number | null = null;

function publish(): void {
  view = active?.view ?? null;
  for (const listener of listeners) listener();
}

function publishActivity(): void {
  for (const listener of activityListeners) listener();
}

function resetActivity(): void {
  if (levelsFrame !== null) cancelAnimationFrame(levelsFrame);
  levelsFrame = null;
  pendingLevels = [];
  levels = [];
  publishActivity();
}

function addLevel(level: number): void {
  // A background window can go minutes without an animation frame.
  if (pendingLevels.length >= VOICE_WAVEFORM_LEVEL_COUNT) pendingLevels.shift();
  pendingLevels.push(level);
  levelsFrame ??= requestAnimationFrame(() => {
    levelsFrame = null;
    levels = [...levels, ...pendingLevels].slice(-VOICE_WAVEFORM_LEVEL_COUNT);
    pendingLevels = [];
    publishActivity();
  });
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function subscribeActivity(listener: () => void): () => void {
  activityListeners.add(listener);
  return () => activityListeners.delete(listener);
}

export const readVoiceRecording = (): VoiceRecordingView | null => view;

export function useVoiceRecording(): VoiceRecordingView | null {
  return useSyncExternalStore(subscribe, readVoiceRecording, readVoiceRecording);
}

/** The recording's recent microphone levels, or none for anyone else. */
export function useVoiceRecordingLevels(id: string | null): readonly number[] {
  const read = () => (id !== null && view?.id === id ? levels : NO_LEVELS);
  return useSyncExternalStore(subscribeActivity, read, read);
}
const NO_LEVELS: readonly number[] = [];

/** What this owner's dictation sounds like so far, until its transcript is ready. */
export function useVoiceLiveText(ownerKey: string | null): string {
  const read = () => (ownerKey === null ? "" : (liveTexts.get(ownerKey) ?? ""));
  return useSyncExternalStore(subscribeActivity, read, read);
}

/** Claims the microphone for this owner; null while another recording holds it. */
export function claimVoiceRecording(input: {
  readonly ownerKey: string;
  readonly config: VoiceRecordingConfig;
  readonly transcriber: VoiceJobTranscriber;
  readonly engineClass: VoiceJobInput["engineClass"];
  readonly measure: Dictation | undefined;
  readonly liveText: boolean;
}): string | null {
  if (active) return null;
  const id = randomUUID();
  const pieces = new VoicePieces();
  const recording: VoiceRecording = {
    view: {
      id,
      ownerKey: input.ownerKey,
      phase: "requesting-permission",
      startedAt: performance.now(),
      origin: input.config.origin,
    },
    config: input.config,
    transcriber: input.transcriber,
    engineClass: input.engineClass,
    measure: input.measure,
    openLive: input.liveText ? input.transcriber.openLive : undefined,
    pieces,
    live: null,
    recorder: createVoiceRecorder({
      onTrackEnded: () => {
        if (active === recording && recording.view.phase === "recording")
          void finishRecording(recording, "interrupted");
      },
      onLevel: (level) => {
        if (active === recording) addLevel(level);
      },
      onSamples: (samples, sampleRate) => recording.live?.feed(samples, sampleRate),
      onPiece: (piece, sampleRate) => {
        pieces.add(piece, sampleRate);
        recording.live?.nextPiece();
      },
    }),
  };
  active = recording;
  resetActivity();
  publish();
  return id;
}

function dropLiveText(ownerKey: string): void {
  if (liveTexts.delete(ownerKey)) publishActivity();
}

function release(recording: VoiceRecording): void {
  recording.live?.stop();
  recording.live = null;
  if (active !== recording) return;
  active = null;
  resetActivity();
  publish();
}

/** Opens the microphone for a claim; "cancelled" when the claim ended first. */
export async function openVoiceRecording(
  id: string,
): Promise<"recording" | "cancelled" | VoiceRecorderErrorKind> {
  const recording = active;
  if (!recording || recording.view.id !== id) return "cancelled";
  const started = await recording.recorder.start();
  if (active !== recording) {
    void recording.recorder.cancel();
    return "cancelled";
  }
  if (!started) {
    const kind = recording.recorder.errorKind ?? "unknown";
    release(recording);
    return kind;
  }
  recording.view = { ...recording.view, phase: "recording", startedAt: performance.now() };
  const { measure } = recording;
  measure?.observe("recording", { ...measure.fields, elapsedMs: elapsed(measure.start) });
  // Not sooner: the environment closes a stream that hears nothing while macOS asks for access.
  if (recording.openLive)
    recording.live = new VoiceLiveText(recording.openLive, recording.config.language, (text) => {
      if (active !== recording) return;
      liveTexts.set(recording.view.ownerKey, text);
      publishActivity();
    });
  publish();
  return "recording";
}

/** Ends a claim whose microphone never opened. */
export function abandonVoiceRecording(id: string): boolean {
  const recording = active;
  if (!recording || recording.view.id !== id) return false;
  release(recording);
  return true;
}

/** Keeps what a commit uses current while a control shows the recording. */
export function updateVoiceRecordingConfig(ownerKey: string, config: VoiceRecordingConfig): void {
  const recording = active;
  if (recording?.view.ownerKey === ownerKey) recording.config = config;
}

export const isRecordingFor = (ownerKey: string | null) =>
  view !== null && view.ownerKey === ownerKey;

/**
 * Ends the recording and hands it to a job. The final flush starts and the job is registered in
 * this task, so leaving right after the click cannot drop the dictation.
 */
export function commitVoiceRecording(
  id: string,
  send: boolean,
  source: "press" | "release" = "press",
): Promise<void> {
  const recording = active;
  if (!recording || recording.view.id !== id || recording.view.phase !== "recording")
    return Promise.resolve();
  if (source === "press" && performance.now() - recording.view.startedAt < ARM_DELAY_MS)
    return Promise.resolve();
  return finishRecording(recording, send ? "send" : "insert");
}

function finishRecording(
  recording: VoiceRecording,
  intent: "send" | "insert" | "interrupted",
): Promise<void> {
  const send = intent === "send";
  const { config, measure, transcriber, engineClass, pieces, view: ended } = recording;
  const { origin } = config;
  const clip = recording.recorder.stop();
  release(recording);
  if (measure) {
    measure.start = performance.now();
    measure.fields.autoSend = send;
    measure.fields.correction = config.correctionField;
    if (intent === "interrupted")
      measure.observe("interrupted", { ...measure.fields, reason: "track-ended" });
    else measure.observe("committed", { ...measure.fields, elapsedMs: elapsed(ended.startedAt) });
  }
  return commitVoiceAudio({
    ownerKey: ended.ownerKey,
    config: { ...config, origin },
    clip,
    interrupted: intent === "interrupted",
    pieces,
    send,
    measure,
    transcriber,
    engineClass,
  });
}

/** Starts the job for a recording that just ended, or for one that is tried again. */
export function commitVoiceAudio(input: {
  readonly ownerKey: string;
  readonly config: VoiceRecordingConfig;
  readonly clip: VoiceJobInput["clip"];
  readonly pieces: VoicePieces;
  readonly send: boolean;
  readonly interrupted?: boolean;
  readonly retry?: boolean;
  readonly measure: Dictation | undefined;
  readonly transcriber: VoiceJobTranscriber;
  readonly engineClass: VoiceJobInput["engineClass"];
}): Promise<void> {
  const { ownerKey, config, measure } = input;
  const { origin, local } = config;
  let deliver: VoiceJobInput["deliver"] = origin
    ? captureVoiceDraftDelivery(origin, measure)
    : (text, send) => local?.deliver(text, send);
  const { done } = startVoiceJob({
    measure,
    ownerKey,
    origin,
    clip: input.clip,
    interrupted: input.interrupted ?? false,
    canQueueSend: !!origin && !input.interrupted && !input.retry,
    pieces: input.pieces,
    send: input.send,
    voiceBridge: input.transcriber,
    engineClass: input.engineClass,
    loadVocabulary: config.loadVocabulary,
    correction: config.correction,
    language: config.language,
    recordAnalytics: config.beginAnalytics(),
    messages: config.messages,
    deliver: (text, send) => deliver(text, send),
    onQueueSend: () => {
      // An attachment lost before the Send click should not veto it.
      if (origin) deliver = captureVoiceDraftDelivery(origin, measure);
    },
    fail: origin
      ? (message, kind) =>
          reportVoiceDraftFailure(origin, message, (shown) =>
            setVoiceJobError(ownerKey, shown, kind),
          )
      : (message, kind) => setVoiceJobError(ownerKey, message, kind),
  });
  return done.finally(() => dropLiveText(ownerKey));
}

/** Discards the recording: its audio goes nowhere. */
export function cancelVoiceRecording(id: string): Promise<void> {
  const recording = active;
  if (!recording || recording.view.id !== id) return Promise.resolve();
  const { measure, config } = recording;
  measure?.observe("cancelled", {
    ...measure.fields,
    reason: "recording",
    elapsedMs: elapsed(measure.start),
  });
  if (recording.view.phase === "recording")
    config.recordAnalytics({
      name: "voice.recording.cancelled",
      properties: { voiceSchemaVersion: 2, stage: "recording" },
    });
  release(recording);
  dropLiveText(recording.view.ownerKey);
  return recording.recorder.cancel();
}

/** Controls on screen, by the owner they show. */
const presenters = new Map<symbol, string>();
let presentedOwners: ReadonlySet<string> = new Set();

function publishPresenters(): void {
  presentedOwners = new Set(presenters.values());
  publish();
}

export function presentVoiceRecording(ownerKey: string): () => void {
  const presenter = Symbol(ownerKey);
  presenters.set(presenter, ownerKey);
  publishPresenters();
  return () => {
    presenters.delete(presenter);
    publishPresenters();
  };
}

const readPresentedOwners = () => presentedOwners;

/** The owners whose dictation a control on screen already shows. */
export function usePresentedVoiceOwners(): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, readPresentedOwners, readPresentedOwners);
}

voiceDraftChanges.discarded = (matches) => {
  if (active && matches(active.view.ownerKey)) void cancelVoiceRecording(active.view.id);
};
voiceDraftChanges.moved = (from, to) => {
  if (active?.view.ownerKey !== from) return;
  const text = liveTexts.get(from);
  if (text) liveTexts.set(to, text);
  liveTexts.delete(from);
  active.view = { ...active.view, ownerKey: to };
  publish();
};

/** @internal Test isolation for the window-level store. */
export function resetVoiceRecordingForTests(): void {
  const recording = active;
  if (recording) {
    release(recording);
    void recording.recorder.cancel();
  }
  presenters.clear();
  liveTexts.clear();
  publishPresenters();
}
