import { dictationSpelling } from "@t3tools/shared/speech";
// Recording ends with its control, but committed dictation must survive thread navigation. Hold the
// job outside React with an owner fixed at stop; delivery must use that owner.

import { useSyncExternalStore } from "react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { DictationVocabulary } from "@t3tools/contracts/transcriptionWords";
import type {
  VoiceCancelTranscriptionRequest,
  VoiceTranscribeRequest,
  VoiceTranscriptionLanguage,
} from "@t3tools/contracts/voice";

import { randomUUID } from "../../lib/utils.ts";
import type { ScientAnalyticsUiEvent } from "@t3tools/contracts/scientAnalytics";
import { msg } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";
import {
  describeVoiceError,
  voiceErrorKind,
  type VoiceErrorKind,
} from "./voiceErrorPresentation.ts";
import type { VoiceDraftOrigin } from "./voiceDraftDelivery.ts";
import type { OpenVoiceLiveStream } from "./voiceLiveText.ts";
import { EmptyVoicePieceError, VoicePieces, type VoicePieceEngine } from "./voicePieces.ts";
import {
  correctVoiceTranscript,
  type VoiceTranscriptCorrectionClient,
} from "./voiceTranscriptCorrectionClient.ts";
import type { VoiceWavClip } from "./voiceWavEncoder.ts";

/** Shown when a recording held no words, in the interface language. */
const emptyTranscriptMessage = (m: MessageResolver) => m(msg("No speech heard"));

export type VoiceJobPhase = "transcribing" | "correcting";

/** Which computer an attempt runs on, and whether another one failed first. */
export interface VoiceJobComputer {
  readonly transcribedOn: "local" | "linked";
  readonly switchedComputer: boolean;
}

/** Turns a committed recording into text through the selected dictation engine. */
export interface VoiceJobTranscriber {
  readonly transcribe: (
    request: VoiceTranscribeRequest,
    signal?: AbortSignal,
    /** Called as each attempt starts. */
    onComputer?: (computer: VoiceJobComputer) => void,
  ) => Promise<{ readonly text: string }>;
  readonly waitingForWorker?: (signal: AbortSignal) => Promise<boolean>;
  readonly cancelTranscriptionRequest?: (request: VoiceCancelTranscriptionRequest) => Promise<void>;
  /** Pieces of a long recording to transcribe at once; one by default. */
  readonly concurrency?: number;
  /** Hears a long recording as one, for models that lose context at a cut; null where it cannot. */
  readonly openWhole?: (
    request: Pick<VoiceTranscribeRequest, "hints" | "language">,
    signal: AbortSignal,
  ) => Promise<NonNullable<VoicePieceEngine["whole"]> | null>;
  /** Transcribes while the user speaks. */
  readonly openLive?: OpenVoiceLiveStream;
}

/** The analytics name of the engine that transcribed. */
export type VoiceEngineClass = "local-whisper" | "chatgpt" | "other";

import { quality, type Dictation } from "./dictationMeasure";
import { elapsed } from "../analytics/experience";

export interface VoiceJobInput {
  readonly measure?: Dictation | undefined;
  /** Fixed at the stop click; the control showing this key displays the job. */
  readonly ownerKey: string;
  /** The draft a composer dictation belongs to, for a notice while that draft is off screen. */
  readonly origin?: VoiceDraftOrigin | null;
  /** The recorder's final flush, already started: the last piece, which is usually all of it. */
  readonly clip: Promise<VoiceWavClip | null>;
  /** The pieces cut before the last one, or a failed recording with the text already heard. */
  readonly pieces?: VoicePieces;
  /** Capture stopped without a user commit. Keep the audio for explicit retry only. */
  readonly interrupted?: boolean;
  readonly send: boolean;
  /** Only a fresh composer recording can be sent while transcription is in progress. */
  readonly canQueueSend?: boolean;
  readonly voiceBridge: VoiceJobTranscriber;
  readonly engineClass: VoiceEngineClass;
  readonly correction: {
    readonly corrector: VoiceTranscriptCorrectionClient;
    readonly stillEnabled?: () => boolean;
    readonly environmentId: EnvironmentId;
  } | null;
  readonly language: VoiceTranscriptionLanguage | undefined;
  readonly loadVocabulary?: (() => Promise<DictationVocabulary>) | undefined;
  readonly recordAnalytics: (event: ScientAnalyticsUiEvent) => void;
  /** Resolves `fail` messages in the interface language at the moment the job fails. */
  readonly messages: MessageResolver;
  /** Called at most once, after the job has left the store. */
  readonly deliver: (text: string, send: boolean) => void;
  readonly onQueueSend?: () => void;
  /** Called at most once, after the job has left the store. */
  readonly fail: (message: string, kind: VoiceErrorKind) => void;
}

interface VoiceJob {
  readonly id: string;
  readonly input: VoiceJobInput;
  send: boolean;
  readonly abortController: AbortController;
  waiting: boolean;
  phase: VoiceJobPhase;
  active: boolean;
  /** Who may retry the recording if this fails; a closing draft hands it to another. */
  recordingOwnerKey: string;
  readonly requestIds: Set<string>;
  readonly startedAt: number;
  transcriptionDurationMs?: number;
  correction: {
    readonly transcript: string;
    readonly abortController: AbortController;
    readonly startedAt: number;
    readonly audioDurationMs: number;
    readonly correctionStartedAt: number;
  } | null;
}

export interface VoiceJobView {
  readonly sendWhenReady: boolean | null;
  readonly waiting: boolean;
  readonly id: string;
  readonly phase: VoiceJobPhase;
  readonly ownerKey: string;
  readonly origin: VoiceDraftOrigin | null;
}

export interface VoiceJobError {
  readonly message: string;
  readonly kind: VoiceErrorKind;
}

/** A recording whose transcription failed, kept in memory so it need not be spoken again. */
export interface FailedVoiceRecording {
  /** Holds the text of the pieces that worked; a retry sends only the others. */
  readonly pieces: VoicePieces;
  /** What they say, until it is taken. */
  readonly heardText: string;
  readonly engineClass: VoiceEngineClass;
}

interface VoiceProcessingSnapshot {
  readonly jobs: ReadonlyMap<string, VoiceJobView>;
  readonly errors: ReadonlyMap<string, VoiceJobError>;
  readonly recordings: ReadonlyMap<string, FailedVoiceRecording>;
}

const emptySnapshot = (): VoiceProcessingSnapshot => ({
  jobs: new Map(),
  errors: new Map(),
  recordings: new Map(),
});

const jobsById = new Map<string, VoiceJob>();
let snapshot = emptySnapshot();
const listeners = new Set<() => void>();

function record(job: VoiceJob, event: ScientAnalyticsUiEvent): void {
  try {
    const d = job.input.measure;
    if (d && (event.name.endsWith(".failed") || event.name.endsWith(".cancelled"))) {
      d.observe(event.name.endsWith(".failed") ? "failed" : "cancelled", {
        ...d.fields,
        reason:
          event.properties.failureClass === "audio"
            ? event.properties.stage === "preparing"
              ? "preparing"
              : "empty"
            : String(event.properties.failureClass ?? event.properties.stage ?? "unknown"),
        elapsedMs: elapsed(d.start),
      });
    }
    job.input.recordAnalytics(event);
  } catch {
    // Analytics must not prevent transcription, delivery, cancellation or fallback.
  }
}

function publish(next: Partial<VoiceProcessingSnapshot>): void {
  snapshot = { ...snapshot, ...next };
  for (const listener of listeners) listener();
}

function publishJobs(): void {
  const jobs = new Map<string, VoiceJobView>();
  for (const job of jobsById.values()) {
    if (job.active)
      jobs.set(job.input.ownerKey, {
        id: job.id,
        phase: job.phase,
        waiting: job.waiting,
        sendWhenReady: job.input.canQueueSend ? job.send : null,
        ownerKey: job.input.ownerKey,
        origin: job.input.origin ?? null,
      });
  }
  publish({ jobs });
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getSnapshot(): VoiceProcessingSnapshot {
  return snapshot;
}

/** The committed job, if any, that a control with this owner key displays. */
export function useVoiceJob(ownerKey: string | null): VoiceJobView | null {
  const read = () => (ownerKey === null ? null : (getSnapshot().jobs.get(ownerKey) ?? null));
  return useSyncExternalStore(subscribe, read, read);
}

/** Every committed job that belongs to a composer draft. */
export function useVoiceDraftJobs(): ReadonlyMap<string, VoiceJobView> {
  const read = () => getSnapshot().jobs;
  return useSyncExternalStore(subscribe, read, read);
}

/** The last committed-job failure for this owner key, until cleared. */
export function useVoiceJobError(ownerKey: string | null): VoiceJobError | null {
  const read = () => (ownerKey === null ? null : (getSnapshot().errors.get(ownerKey) ?? null));
  return useSyncExternalStore(subscribe, read, read);
}

export function setVoiceJobError(
  ownerKey: string,
  message: string,
  kind: VoiceErrorKind = "other",
): void {
  const errors = new Map(snapshot.errors);
  errors.set(ownerKey, { message, kind });
  publish({ errors });
}

export function clearVoiceJobError(ownerKey: string | null): void {
  if (ownerKey === null || !snapshot.errors.has(ownerKey)) return;
  const errors = new Map(snapshot.errors);
  errors.delete(ownerKey);
  publish({ errors });
}

/** The text a partly failed recording holds, handed over once; its missing audio stays. */
export function takeHeardVoiceText(ownerKey: string): string {
  const recording = readFailedVoiceRecording(ownerKey);
  if (!recording) return "";
  const text = recording.pieces.takeHeard();
  publish({
    recordings: new Map(snapshot.recordings).set(ownerKey, { ...recording, heardText: "" }),
  });
  return text;
}

export function readFailedVoiceRecording(ownerKey: string): FailedVoiceRecording | null {
  return snapshot.recordings.get(ownerKey) ?? null;
}

/** The recording a failed job left for this owner key, until it is retried or replaced. */
export function useFailedVoiceRecording(ownerKey: string): FailedVoiceRecording | null {
  const read = () => readFailedVoiceRecording(ownerKey);
  return useSyncExternalStore(subscribe, read, read);
}

/** Each holds its audio until it is retried or replaced, so only the latest few are worth it. */
const MAX_FAILED_RECORDINGS = 5;

function keepFailedVoiceRecording(job: VoiceJob, pieces: VoicePieces): void {
  const { ownerKey, engineClass } = job.input;
  const keptFor = job.recordingOwnerKey;
  // Handed over by a closed draft, it does not replace the receiving draft's own.
  if (keptFor !== ownerKey && snapshot.recordings.has(keptFor)) return;
  const recordings = new Map(snapshot.recordings).set(keptFor, {
    pieces,
    heardText: pieces.heard,
    engineClass,
  });
  for (const key of recordings.keys()) {
    if (recordings.size <= MAX_FAILED_RECORDINGS) break;
    recordings.delete(key);
  }
  publish({ recordings });
}

export function discardFailedVoiceRecording(ownerKey: string): void {
  if (!snapshot.recordings.has(ownerKey)) return;
  const recordings = new Map(snapshot.recordings);
  recordings.delete(ownerKey);
  publish({ recordings });
}

const draftOwnerKey = (draftKey: string) => `draft:${draftKey}`;

/** The recording in progress follows its draft too; voiceRecording.ts sets these. */
export const voiceDraftChanges: {
  discarded: (matches: (ownerKey: string) => boolean) => void;
  moved: (fromOwnerKey: string, toOwnerKey: string) => void;
} = { discarded: () => undefined, moved: () => undefined };

/**
 * Ends the dictation of discarded drafts: a failed recording, and a job still running, whose text
 * would reappear in the emptied draft or in a new one with the same key.
 */
export function forgetVoiceDrafts(discarded: (draftKey: string) => boolean): void {
  const prefix = draftOwnerKey("");
  const matches = (ownerKey: string) =>
    ownerKey.startsWith(prefix) && discarded(ownerKey.slice(prefix.length));
  voiceDraftChanges.discarded(matches);
  for (const job of jobsById.values()) {
    if (matches(job.recordingOwnerKey)) void cancelVoiceJob(job.id);
  }
  for (const key of snapshot.errors.keys()) if (matches(key)) clearVoiceJobError(key);
  for (const key of snapshot.recordings.keys()) if (matches(key)) discardFailedVoiceRecording(key);
}

/**
 * Hands the recordings of a draft that closes by itself to another one, for a retry there. A job
 * still running finishes, and its text is offered to copy.
 */
export function moveVoiceDraft(fromDraftKey: string, toDraftKey: string): void {
  const from = draftOwnerKey(fromDraftKey);
  const to = draftOwnerKey(toDraftKey);
  voiceDraftChanges.moved(from, to);
  for (const job of jobsById.values()) {
    if (job.recordingOwnerKey === from) job.recordingOwnerKey = to;
  }
  clearVoiceJobError(from);
  const recording = snapshot.recordings.get(from);
  if (!recording) return;
  const recordings = new Map(snapshot.recordings);
  recordings.delete(from);
  if (!recordings.has(to)) recordings.set(to, recording);
  publish({ recordings });
}

/** Ends the job exactly once; later results, cancels and fallbacks become no-ops. */
function settle(job: VoiceJob): boolean {
  if (!job.active) return false;
  job.active = false;
  jobsById.delete(job.id);
  publishJobs();
  return true;
}

function complete(
  job: VoiceJob,
  text: string,
  startedAt: number,
  audioDurationMs: number,
  correctionOutcome = "disabled",
): void {
  if (!settle(job)) return;
  try {
    const d = job.input.measure;
    if (d) {
      if (job.correction) {
        d.fields.correction = correctionOutcome;
        d.fields.correctionMs = elapsed(job.correction.correctionStartedAt);
      }
      d.observe("transcribed", { ...d.fields, elapsedMs: elapsed(d.start) });
    }
    job.input.deliver(text, job.send);
  } catch (error) {
    record(job, {
      name: "voice.transcription.failed",
      properties: {
        voiceSchemaVersion: 2,
        engineClass: job.input.engineClass,
        failureClass: "delivery",
        stage: "delivering",
        durationMs: performance.now() - job.startedAt,
      },
    });
    throw error;
  }
  record(job, {
    name: "voice.transcription.completed",
    properties: {
      engineClass: job.input.engineClass,
      voiceSchemaVersion: 2,
      durationMs: performance.now() - job.startedAt,
      transcriptionDurationMs: job.transcriptionDurationMs ?? performance.now() - startedAt,
      ...(job.correction
        ? { correctionDurationMs: performance.now() - job.correction.correctionStartedAt }
        : {}),
      correctionOutcome,
      audioDurationMs,
    },
  });
}

async function run(job: VoiceJob): Promise<void> {
  const { input } = job;
  record(job, {
    name: "voice.transcription.started",
    properties: {
      voiceSchemaVersion: 2,
      engineClass: job.input.engineClass,
      languageMode: input.language ? "explicit" : "automatic",
    },
  });
  let interrupted = input.interrupted;
  const clip = await input.clip.catch(() => {
    // A failed flush may have lost the tail. Never send just the preceding pieces.
    interrupted = true;
    return null;
  });
  if (!job.active) return;
  const pieces = input.pieces ?? new VoicePieces();
  if (clip) pieces.addClip(clip);
  if (interrupted || pieces.count === 0) {
    if (settle(job)) {
      record(job, {
        name: "voice.transcription.failed",
        properties: {
          voiceSchemaVersion: 2,
          engineClass: job.input.engineClass,
          failureClass: "audio",
          stage: "preparing",
          durationMs: performance.now() - job.startedAt,
        },
      });
      if (interrupted) {
        if (pieces.count > 0) keepFailedVoiceRecording(job, pieces);
        input.fail(input.messages(msg("Voice recording was interrupted.")), "other");
      } else input.fail(emptyTranscriptMessage(input.messages), "no-speech");
    }
    return;
  }
  const audioDurationMs = pieces.durationMs;
  const d = input.measure;
  if (d) {
    d.fields.flushMs = elapsed(d.start);
    d.fields.quality = clip ? quality(clip) : "unknown";
    d.fields.audioMs = audioDurationMs;
  }
  const startedAt = performance.now();
  try {
    // Only spelling and correction wait for words with ChatGPT, which takes no hints.
    const words = input.loadVocabulary?.().catch(() => undefined);
    const hinted = input.engineClass === "chatgpt" ? undefined : await words;
    if (!job.active) return;
    const recognitionFields = {
      ...(hinted?.hints.length ? { hints: hinted.hints } : {}),
      ...(input.language ? { language: input.language } : {}),
    };
    const wait = input.voiceBridge.waitingForWorker;
    const waitController = new AbortController();
    const signal = AbortSignal.any([waitController.signal, job.abortController.signal]);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      if (!wait || signal.aborted) return;
      const waiting = await wait(signal).catch(() => false);
      if (signal.aborted) return;
      if (job.waiting !== waiting) {
        if (d && waiting) d.fields.waiting = true;
        job.waiting = waiting;
        publishJobs();
      }
      timer = setTimeout(() => void poll(), 1_000);
    };
    if (wait) timer = setTimeout(() => void poll(), 2_000);
    const recognition = performance.now();
    if (d) d.fields.vocabularyMs = Math.round(recognition - startedAt);
    const transcribeClip = async (part: VoiceWavClip) => {
      const requestId = randomUUID();
      job.requestIds.add(requestId);
      const request: VoiceTranscribeRequest = {
        requestId,
        audioBase64: part.base64,
        mimeType: "audio/wav",
        sampleRateHz: part.sampleRateHz,
        durationMs: part.durationMs,
        ...recognitionFields,
      };
      const result = await input.voiceBridge
        .transcribe(request, job.abortController.signal, (computer) => {
          if (d) Object.assign(d.fields, computer);
        })
        .finally(() => job.requestIds.delete(requestId));
      return result.text;
    };
    const transcribe = async () => {
      const whole =
        pieces.count > 1
          ? await input.voiceBridge
              .openWhole?.(recognitionFields, job.abortController.signal)
              .catch(() => null)
          : null;
      return pieces.transcribe(
        {
          concurrency: input.voiceBridge.concurrency ?? 1,
          transcribe: transcribeClip,
          ...(whole ? { whole } : {}),
        },
        job.abortController.signal,
      );
    };
    const transcript = await transcribe().finally(() => {
      waitController.abort();
      clearTimeout(timer);
      job.waiting = false;
    });
    job.transcriptionDurationMs = performance.now() - startedAt;
    if (!job.active) return;
    if (d) d.fields.recognitionMs = elapsed(recognition);
    const vocabulary = await words;
    if (!job.active) return;
    const applySpelling = dictationSpelling(vocabulary?.words ?? []);
    const text = applySpelling(transcript.trim());
    if (d) {
      d.fields.spellingChanged = text !== transcript.trim();
    }
    if (!text) {
      if (!settle(job)) return;
      record(job, {
        name: "voice.transcription.failed",
        properties: {
          voiceSchemaVersion: 2,
          engineClass: job.input.engineClass,
          failureClass: "audio",
          stage: "transcribing",
          durationMs: performance.now() - job.startedAt,
          transcriptionDurationMs: job.transcriptionDurationMs,
        },
      });
      // Another engine may hear what this one did not, unless nobody spoke.
      if (pieces.canRetry) keepFailedVoiceRecording(job, pieces);
      input.fail(emptyTranscriptMessage(input.messages), "no-speech");
      return;
    }
    // The original controller may be unmounted and its settings stale.
    if (!input.correction || input.correction.stillEnabled?.() === false) {
      complete(job, text, startedAt, audioDurationMs);
      return;
    }

    const abortController = new AbortController();
    job.correction = {
      transcript: text,
      abortController,
      startedAt,
      audioDurationMs,
      correctionStartedAt: performance.now(),
    };
    job.phase = "correcting";
    publishJobs();
    const corrected = await correctVoiceTranscript({
      enabled: true,
      correctionClient: input.correction.corrector,
      environmentId: input.correction.environmentId,
      transcript: text,
      ...(vocabulary?.hints.length ? { hints: vocabulary.hints } : {}),
      ...(input.language ? { language: input.language } : {}),
      signal: abortController.signal,
    });
    complete(job, applySpelling(corrected.text), startedAt, audioDurationMs, corrected.kind);
  } catch (error) {
    if (!settle(job)) return;
    record(job, {
      name: "voice.transcription.failed",
      properties: {
        voiceSchemaVersion: 2,
        engineClass: job.input.engineClass,
        failureClass: "engine",
        stage: "transcribing",
        durationMs: performance.now() - job.startedAt,
        transcriptionDurationMs: performance.now() - startedAt,
      },
    });
    keepFailedVoiceRecording(job, pieces);
    input.fail(
      error instanceof EmptyVoicePieceError
        ? input.messages(msg("Part of the recording couldn't be transcribed."))
        : describeVoiceError(error, input.messages),
      voiceErrorKind(error),
    );
  }
}

/**
 * Takes ownership of a committed stop. The job is registered synchronously so
 * a navigation in the same task already finds it; `done` settles when it ends.
 */
export function startVoiceJob(input: VoiceJobInput): {
  readonly id: string;
  readonly done: Promise<void>;
} {
  const job: VoiceJob = {
    id: randomUUID(),
    input,
    send: input.send,
    phase: "transcribing",
    waiting: false,
    abortController: new AbortController(),
    active: true,
    recordingOwnerKey: input.ownerKey,
    requestIds: new Set(),
    startedAt: performance.now(),
    correction: null,
  };
  jobsById.set(job.id, job);
  clearVoiceJobError(input.ownerKey);
  discardFailedVoiceRecording(input.ownerKey);
  publishJobs();
  return { id: job.id, done: run(job) };
}

/** A click is for this job only. Retry and the next dictation never inherit it. */
export function setVoiceJobSend(id: string, send: boolean): void {
  const job = jobsById.get(id);
  if (!job?.active || !job.input.canQueueSend || job.input.ownerKey !== job.recordingOwnerKey)
    return;
  if (send && !job.send) job.input.onQueueSend?.();
  job.send = send;
  if (job.input.measure) job.input.measure.fields.autoSend = send;
  publishJobs();
}

/** Cancels one job's own host request and correction; never a global cancel. */
export async function cancelVoiceJob(id: string): Promise<void> {
  const job = jobsById.get(id);
  if (!job) return;
  const phase = job.phase;
  const requestIds = [...job.requestIds];
  job.abortController.abort();
  job.correction?.abortController.abort();
  if (!settle(job)) return;
  record(job, {
    name: "voice.transcription.cancelled",
    properties: {
      voiceSchemaVersion: 2,
      stage:
        phase === "transcribing" &&
        requestIds.length === 0 &&
        job.transcriptionDurationMs === undefined
          ? "preparing"
          : phase,
      durationMs: performance.now() - job.startedAt,
      ...(job.transcriptionDurationMs === undefined
        ? {}
        : { transcriptionDurationMs: job.transcriptionDurationMs }),
      ...(job.correction
        ? {
            correctionDurationMs: performance.now() - job.correction.correctionStartedAt,
            correctionOutcome: "cancelled",
          }
        : {}),
    },
  });
  await Promise.all(
    requestIds.map((requestId) =>
      job.input.voiceBridge.cancelTranscriptionRequest?.({ requestId }).catch(() => undefined),
    ),
  );
}

export function cancelVoiceJobsForOwner(ownerKey: string): void {
  for (const job of jobsById.values()) {
    if (job.input.ownerKey === ownerKey) void cancelVoiceJob(job.id);
  }
}

/** Completes a correcting job with its local transcript; a late correction is ignored. */
export function finishVoiceJobWithOriginal(id: string): void {
  const job = jobsById.get(id);
  const correction = job?.correction;
  if (!job || !correction || job.phase !== "correcting") return;
  correction.abortController.abort();
  complete(
    job,
    correction.transcript,
    correction.startedAt,
    correction.audioDurationMs,
    "bypassed",
  );
}

/** @internal Test isolation for the window-level store. */
export function resetVoiceProcessingForTests(): void {
  jobsById.clear();
  snapshot = emptySnapshot();
  for (const listener of listeners) listener();
}
