// SCIENT-OWNED: dictation with ChatGPT or a cloud engine from Accounts. The recording is captured
// like T3's and streamed into pieces transcribed while recording continues. A failed dictation keeps
// its pieces under a recording URI, so T3's Retry sends only the missing ones and dismissing it
// inserts what was heard. Nothing limits how long a dictation runs.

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
  type SpeechTranscriptionOptions,
  VoiceTranscriptionLanguage,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { msg } from "gt-react";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { createBrowserPcmCapture } from "../../speech/browserPcmCapture";
import {
  dictationCommand,
  makeDictationTranscriber,
  SIGN_IN_TO_DICTATE_MESSAGE,
} from "./chatGptDictation";
import type { ScientDictationContext, ScientDictationDestination } from "./dictationDestination";
import { DictationPieceStream, isVoiceTranscriptionError } from "./dictationPieces";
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

/** A dictation's pieces, kept after a failure until it is retried, dismissed or discarded. */
type FailedDictation = {
  readonly pieces: DictationPieceStream;
  readonly applySpelling: (text: string) => string;
  /** Dismissed: the text already heard is what it transcribes to. */
  keep: boolean;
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
}) {
  const failed = new Map<string, FailedDictation>();
  const recordings = new WeakMap<AbortSignal, string>();
  let count = 0;
  let current: { readonly uri: string; readonly prepared: PreparedVoiceTranscription } | null =
    null;
  let stopped: string | null = null;

  const settle = async (
    uri: string,
    dictation: FailedDictation,
    signal: AbortSignal,
    run: () => Promise<string>,
  ): Promise<string> => {
    try {
      return dictation.applySpelling(await run());
    } catch (cause) {
      throwIfVoiceTranscriptionAborted(signal);
      failed.set(uri, dictation);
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
    const selection = dictationSelection(input.destination, input.getContext());
    const language = dictationRequestLanguage(options.speechLanguage);
    const applySpelling = options.applySpelling ?? ((text: string) => text);
    const transcriber = makeDictationTranscriber(
      runDictation,
      input.destination.environmentId,
      selection,
    );
    const transcribePiece = async (samples: Float32Array, pieceSignal: AbortSignal) => {
      if (!input.hasAudioConsent())
        throw new VoiceTranscriptionError({
          code: "cancelled",
          ...translatableMessage(msg("Voice transcription was cancelled.")),
        });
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
    // Audio streams in while recording; pieces go out as they are cut.
    const live = new DictationPieceStream(CAPTURE_SAMPLE_RATE_HZ, transcribePiece, signal);
    return {
      locale: language ?? "auto",
      streaming: {
        feed: (pcm: Float32Array) => live.feed(pcm),
        finish: ({ signal: finishSignal }) =>
          settle(recording, { pieces: live, applySpelling, keep: false }, finishSignal, () =>
            live.finish(finishSignal),
          ),
      },
      // A failed dictation sends only its missing pieces again. A recording that ended before
      // streaming began is read back a second at a time.
      transcribe: async (uri, { signal: transcriptionSignal }) => {
        const retried = failed.get(uri);
        if (retried)
          return settle(uri, retried, transcriptionSignal, async () =>
            retried.keep ? retried.pieces.heard : retried.pieces.retry(transcriptionSignal),
          );
        const response = await fetch(uri, { signal: transcriptionSignal });
        const blob = await response.blob();
        throwIfVoiceTranscriptionAborted(transcriptionSignal);
        const stream = new DictationPieceStream(
          CAPTURE_SAMPLE_RATE_HZ,
          transcribePiece,
          transcriptionSignal,
        );
        const step = CAPTURE_SAMPLE_RATE_HZ * Float32Array.BYTES_PER_ELEMENT;
        for (let offset = 0; offset < blob.size; offset += step) {
          stream.feed(new Float32Array(await blob.slice(offset, offset + step).arrayBuffer()));
          throwIfVoiceTranscriptionAborted(transcriptionSignal);
        }
        return settle(
          uri,
          { pieces: stream, applySpelling, keep: false },
          transcriptionSignal,
          () => stream.finish(transcriptionSignal),
        );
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
    cancelRecording: capture.cancelRecording,
    deleteRecording: (uri: string) => {
      failed.delete(uri);
      if (!uri.startsWith(STREAMED_RECORDING)) capture.deleteRecording(uri);
    },
    transcriber: {
      prepare: async (options: VoiceTranscriptionOptions) => {
        const uri = `${STREAMED_RECORDING}${(count += 1)}`;
        recordings.set(options.signal, uri);
        const prepared = await capture.transcriber.prepare(options);
        current = { uri, prepared };
        return {
          get locale() {
            return prepared.locale;
          },
          // Once it failed, its pieces are retried through `transcribe`.
          get streaming() {
            return failed.has(uri) ? undefined : prepared.streaming;
          },
          transcribe: prepared.transcribe,
        } satisfies PreparedVoiceTranscription;
      },
    },
    /** Dismissing a failed dictation that heard something: its next transcript is that text, once. */
    keepHeard: (): boolean => {
      const dictation = [...failed.values()].at(-1);
      if (!dictation?.pieces.heard || dictation.keep) return false;
      dictation.keep = true;
      return true;
    },
  };
}
