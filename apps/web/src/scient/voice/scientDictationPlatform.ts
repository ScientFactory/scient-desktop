// SCIENT-OWNED: dictation with ChatGPT or a cloud engine from Accounts. The recording is captured
// like T3's and streamed into pieces transcribed while recording continues. A failed dictation keeps
// its pieces under a recording URI, so T3's Retry sends only the missing ones, and what it heard
// becomes its draft's recovery. Nothing limits how long a dictation runs.

import {
  type PreparedVoiceTranscription,
  throwIfVoiceTranscriptionAborted,
  type VoiceInputFailure,
  type VoiceRecorder,
  type VoiceTranscriptionOptions,
  VoiceTranscriptionError,
} from "@t3tools/client-runtime/voice-input";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { translatableMessage } from "@t3tools/client-runtime/errors";
import {
  type DictationInput,
  type EnvironmentId,
  type SpeechTranscriptionOptions,
  VoiceTranscriptionLanguage,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { msg } from "gt-react";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { createBrowserPcmCapture } from "../../speech/browserPcmCapture";
import {
  cloudDictationChoicesCommand,
  dictationCommand,
  makeDictationTranscriber,
  SIGN_IN_TO_DICTATE_MESSAGE,
} from "./chatGptDictation";
import type { ScientDictationContext, ScientDictationDestination } from "./dictationDestination";
import { DictationPieceStream, isVoiceTranscriptionError } from "./dictationPieces";
import {
  DictationRecovery,
  type DictationRecoveryDraft,
  settleDictationRecovery,
} from "./dictationRecovery";
import { encodeWavClip } from "./voiceWavEncoder";

/** The capture worklet's output rate. */
const CAPTURE_SAMPLE_RATE_HZ = 16_000;
/** Names a streamed recording, which has no file of its own: its audio lives in its pieces. */
const STREAMED_RECORDING = "scient-dictation:";
let languageGuard: ((value: unknown) => value is VoiceTranscriptionLanguage) | undefined;
const isVoiceTranscriptionLanguage = (value: unknown): value is VoiceTranscriptionLanguage =>
  (languageGuard ??= Schema.is(VoiceTranscriptionLanguage))(value);

type RecordingOptions = SpeechTranscriptionOptions & {
  readonly applySpelling?: (text: string) => string;
};

/** A recording's pieces, kept after a failure until its recovery is settled. */
type Dictation = {
  readonly pieces: DictationPieceStream;
  readonly applySpelling: (text: string) => string;
  readonly locale: string;
  /** Set once it failed: Retry sends its missing pieces, anything else keeps what it heard. */
  recovery: DictationRecovery | null;
  /** Reports what it heard as kept, in the analytics context it failed in. */
  reportKept?: () => void;
};

/** A language the dictation request names, or none for automatic detection. */
export function dictationRequestLanguage(
  speechLanguage: string,
): VoiceTranscriptionLanguage | undefined {
  const primary = speechLanguage.split(/[-_]/u)[0]?.toLowerCase() ?? "";
  return isVoiceTranscriptionLanguage(primary) ? primary : undefined;
}

/** Which engine transcribes a Scient destination. */
export function dictationSelection(
  destination: ScientDictationDestination,
  context: ScientDictationContext | null,
): DictationInput["selection"] {
  if (destination.kind === "engine") return { kind: "cloud", engineId: destination.engineId };
  if (context?.chatGptInstanceId) return { kind: "chatgpt", instanceId: context.chatGptInstanceId };
  throw new VoiceTranscriptionError({
    code: "unavailable",
    message: context?.chatGptUnavailableMessage ?? SIGN_IN_TO_DICTATE_MESSAGE,
  });
}

/** Each environment's Accounts engines, by id: whether it could dictate when last listed. */
const listedEngines = new Map<EnvironmentId, ReadonlyMap<string, boolean>>();
const listingEngines = new Map<EnvironmentId, Promise<void>>();

/** Lists an environment's Accounts engines again, in the background: a press never waits for it. */
export function refreshDictationEngines(environmentId: EnvironmentId): Promise<void> {
  const running = listingEngines.get(environmentId);
  if (running) return running;
  const listing = runAtomCommand(
    appAtomRegistry,
    cloudDictationChoicesCommand,
    { environmentId, input: undefined },
    { reportFailure: false },
  )
    .then((result) => {
      if (result._tag !== "Success") return;
      listedEngines.set(
        environmentId,
        new Map(
          result.value.map((engine) => [
            engine.id,
            !engine.reconnect && !engine.needsModel && engine.uploadConsent !== false,
          ]),
        ),
      );
    })
    .catch(() => undefined)
    .finally(() => listingEngines.delete(environmentId));
  listingEngines.set(environmentId, listing);
  return listing;
}

/**
 * Whether a destination can dictate when the mic is pressed, decided at once. ChatGPT needs a ready
 * sign-in, or one still being checked, which is resolved when the first piece is sent. An Accounts
 * engine must have been listed with its key and upload consent; until its environment's engines were
 * read, the press records as before. Each check lists them again for the next press.
 */
export function scientDictationRuns(
  destination: ScientDictationDestination,
  context: ScientDictationContext | null,
): boolean {
  if (destination.kind === "chatgpt")
    return Boolean(context?.chatGptInstanceId) || context?.chatGptWait === "pending";
  void refreshDictationEngines(destination.environmentId);
  const engines = listedEngines.get(destination.environmentId);
  return engines === undefined || engines.get(destination.engineId) === true;
}

const runDictation: Parameters<typeof makeDictationTranscriber>[0] = (target, options) =>
  runAtomCommand(appAtomRegistry, dictationCommand, target, {
    reportFailure: false,
    ...(options ? { signal: options.signal } : {}),
  });

export function createScientDictationPlatform(input: {
  readonly destination: ScientDictationDestination;
  readonly hasAudioConsent: () => boolean;
  readonly getTranscriptionOptions: (
    signal: AbortSignal,
  ) => RecordingOptions | Promise<RecordingOptions>;
  /** Read when recording starts: which ChatGPT sign-in transcribes. */
  readonly getContext: () => ScientDictationContext | null;
  readonly getMicrophoneId: () => string | Promise<string>;
  readonly onLevel: (level: number) => void;
  readonly onError: (failure: VoiceInputFailure) => void;
  /** The draft a failure's recovery belongs to: the one being dictated into. */
  readonly getDraft: () => DictationRecoveryDraft | null;
  /** Taken when a dictation fails: reports its heard text once it is kept for its draft. */
  readonly keptReport: () => () => void;
}) {
  const dictations = new Map<string, Dictation>();
  const recordings = new WeakMap<AbortSignal, string>();
  let count = 0;
  let current: {
    readonly uri: string;
    readonly prepared: PreparedVoiceTranscription;
    readonly signal: AbortSignal;
  } | null = null;
  let stopped: string | null = null;
  /** The last failure said the destination cannot run, which T3's state carries only as text. */
  let unavailable = false;
  const noteFailure = (cause: unknown) => {
    unavailable = isVoiceTranscriptionError(cause) && cause.code === "unavailable";
  };

  /** Drops a recording's audio and every reference to it; a failed one first keeps what it heard. */
  const forget = (uri: string) => {
    if (current?.uri === uri) current = null;
    if (stopped === uri) stopped = null;
    const dictation = dictations.get(uri);
    if (!dictation) return;
    dictations.delete(uri);
    const recovery = dictation.recovery;
    if (recovery?.open && settleDictationRecovery(recovery, "kept")) dictation.reportKept?.();
    dictation.pieces.release();
  };

  const settle = async (
    uri: string,
    dictation: Dictation,
    signal: AbortSignal,
    run: () => Promise<string>,
  ): Promise<string> => {
    try {
      const text = dictation.applySpelling(await run());
      // A Retry's recovery is settled once its transcript reaches the draft.
      if (!dictation.recovery) forget(uri);
      return text;
    } catch (cause) {
      throwIfVoiceTranscriptionAborted(signal);
      noteFailure(cause);
      const draft = input.getDraft();
      if (!dictation.recovery && draft) {
        dictation.reportKept = input.keptReport();
        dictation.recovery = new DictationRecovery(draft, dictation.locale, {
          heard: () => dictation.applySpelling(dictation.pieces.heard),
          release: () => forget(uri),
        });
      }
      if (isVoiceTranscriptionError(cause)) throw cause;
      throw new VoiceTranscriptionError({
        code: "transcription-failed",
        message: cause instanceof Error ? cause.message : String(cause),
        cause,
      });
    }
  };

  const capture = createBrowserPcmCapture(input, async ({ signal }) => {
    const recording = recordings.get(signal) ?? `${STREAMED_RECORDING}${(count += 1)}`;
    const options = await input.getTranscriptionOptions(signal);
    throwIfVoiceTranscriptionAborted(signal);
    const language = dictationRequestLanguage(options.speechLanguage);
    const applySpelling = options.applySpelling ?? ((text: string) => text);
    // A ChatGPT sign-in still being checked is chosen when the first piece is sent; until then a
    // piece fails in a way that is tried again.
    const transcriberFor = (context: ScientDictationContext | null) => {
      if (!context?.chatGptInstanceId && context?.chatGptWait === "pending")
        throw new VoiceTranscriptionError({
          code: "transcription-failed",
          message: context.chatGptUnavailableMessage,
        });
      return makeDictationTranscriber(
        runDictation,
        input.destination.environmentId,
        dictationSelection(input.destination, context),
      );
    };
    const starting = input.getContext();
    let transcriber =
      input.destination.kind === "chatgpt" && starting?.chatGptWait === "pending"
        ? null
        : transcriberFor(starting);
    const transcribePiece = async (samples: Float32Array, pieceSignal: AbortSignal) => {
      if (!input.hasAudioConsent())
        throw new VoiceTranscriptionError({
          code: "cancelled",
          ...translatableMessage(msg("Voice transcription was cancelled.")),
        });
      transcriber ??= transcriberFor(input.getContext());
      const clip = encodeWavClip([samples], CAPTURE_SAMPLE_RATE_HZ);
      const result = await transcriber.transcribe(
        {
          audioBase64: clip.base64,
          mimeType: "audio/wav",
          sampleRateHz: clip.sampleRateHz,
          durationMs: clip.durationMs,
          ...(options.speechHints?.length ? { hints: options.speechHints } : {}),
          ...(language ? { language } : {}),
        },
        pieceSignal,
      );
      return result.text;
    };
    const locale = language ?? "auto";
    // Audio streams in while recording; pieces go out as they are cut.
    const live = new DictationPieceStream(CAPTURE_SAMPLE_RATE_HZ, transcribePiece, signal);
    const dictation: Dictation = { pieces: live, applySpelling, locale, recovery: null };
    dictations.set(recording, dictation);
    return {
      locale,
      streaming: {
        feed: (pcm: Float32Array) => live.feed(pcm),
        finish: ({ signal: finishSignal }) =>
          settle(recording, dictation, finishSignal, () => live.finish(finishSignal)),
      },
      // A failed dictation sends only its missing pieces again. A recording that ended before
      // streaming began is read back a second at a time.
      transcribe: async (uri, { signal: transcriptionSignal }) => {
        const retried = dictations.get(uri);
        if (retried?.recovery?.open)
          return settle(uri, retried, transcriptionSignal, () =>
            retried.pieces.retry(transcriptionSignal),
          );
        const response = await fetch(uri, { signal: transcriptionSignal });
        const blob = await response.blob();
        throwIfVoiceTranscriptionAborted(transcriptionSignal);
        const stream = new DictationPieceStream(
          CAPTURE_SAMPLE_RATE_HZ,
          transcribePiece,
          transcriptionSignal,
        );
        const readBack: Dictation = { pieces: stream, applySpelling, locale, recovery: null };
        dictations.set(uri, readBack);
        const step = CAPTURE_SAMPLE_RATE_HZ * Float32Array.BYTES_PER_ELEMENT;
        for (let offset = 0; offset < blob.size; offset += step) {
          stream.feed(new Float32Array(await blob.slice(offset, offset + step).arrayBuffer()));
          throwIfVoiceTranscriptionAborted(transcriptionSignal);
        }
        return settle(uri, readBack, transcriptionSignal, () => stream.finish(transcriptionSignal));
      },
    };
  });

  // A streamed recording has no file, so it is named once it stops: T3 retries only a named one.
  const recorder: VoiceRecorder = {
    get uri() {
      return capture.recorder.uri ?? stopped;
    },
    prepareToRecordAsync: (signal) => {
      stopped = null;
      return capture.recorder.prepareToRecordAsync(signal);
    },
    record: () => capture.recorder.record(),
    stop: async () => {
      await capture.recorder.stop();
      if (current?.prepared.streaming) stopped = current.uri;
    },
  };

  return {
    recorder,
    cancelRecording: () => {
      capture.cancelRecording();
      // T3 collects the URIs to delete before Stop names a streamed recording, so one discarded
      // while recording is released here, unless it failed and waits for Retry.
      if (current?.signal.aborted && !dictations.get(current.uri)?.recovery) forget(current.uri);
    },
    deleteRecording: (uri: string) => {
      forget(uri);
      if (!uri.startsWith(STREAMED_RECORDING)) capture.deleteRecording(uri);
    },
    transcriber: {
      prepare: async (options: VoiceTranscriptionOptions) => {
        // A new recording ends any older one's chance of a Retry, and an abandoned one has no URI
        // the controller could delete.
        for (const uri of dictations.keys()) forget(uri);
        const uri = `${STREAMED_RECORDING}${(count += 1)}`;
        recordings.set(options.signal, uri);
        unavailable = false;
        const prepared = await capture.transcriber.prepare(options).catch((cause: unknown) => {
          noteFailure(cause);
          throw cause;
        });
        current = { uri, prepared, signal: options.signal };
        return {
          get locale() {
            return prepared.locale;
          },
          // Once it failed, its pieces are retried through `transcribe`.
          get streaming() {
            return dictations.get(uri)?.recovery?.open ? undefined : prepared.streaming;
          },
          transcribe: prepared.transcribe,
        } satisfies PreparedVoiceTranscription;
      },
    },
    /** Whether the last failure was a destination that cannot run, such as a missing sign-in. */
    unavailable: (): boolean => unavailable,
    /** The failed dictation whose fate is still open, if any. */
    recovery: (): DictationRecovery | null => {
      for (const dictation of [...dictations.values()].toReversed())
        if (dictation.recovery?.open) return dictation.recovery;
      return null;
    },
    /** Audio still held as Blobs, for every recording this platform knows. */
    get retainedAudioBytes(): number {
      let bytes = 0;
      for (const dictation of dictations.values()) bytes += dictation.pieces.retainedBytes;
      return bytes;
    },
  };
}
