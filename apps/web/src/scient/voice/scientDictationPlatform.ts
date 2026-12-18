// SCIENT-OWNED: dictation with ChatGPT or a cloud engine from Accounts. These engines take one clip
// per request, so the recording is captured like T3's, then cut at pauses into pieces that are
// transcribed and joined. Nothing limits how long a dictation runs.

import {
  throwIfVoiceTranscriptionAborted,
  type VoiceInputFailure,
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
import { cutDictationPieces, transcribeDictationPieces } from "./dictationPieces";
import { encodeWavClip } from "./voiceWavEncoder";

/** The capture worklet's output rate. */
const CAPTURE_SAMPLE_RATE_HZ = 16_000;
const isVoiceTranscriptionLanguage = Schema.is(VoiceTranscriptionLanguage);
const isVoiceTranscriptionError = Schema.is(VoiceTranscriptionError);

type RecordingOptions = SpeechTranscriptionOptions & {
  readonly applySpelling?: (text: string) => string;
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
  return createBrowserPcmCapture(input, async ({ signal }) => {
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
    return {
      locale: language ?? "auto",
      transcribe: async (uri, { signal: transcriptionSignal }) => {
        const response = await fetch(uri, { signal: transcriptionSignal });
        const samples = new Float32Array(await response.arrayBuffer());
        throwIfVoiceTranscriptionAborted(transcriptionSignal);
        const pieces = cutDictationPieces(samples, CAPTURE_SAMPLE_RATE_HZ);
        try {
          const text = await transcribeDictationPieces(
            pieces,
            async (piece, pieceSignal) => {
              if (!input.hasAudioConsent())
                throw new VoiceTranscriptionError({
                  code: "cancelled",
                  ...translatableMessage(msg("Voice transcription was cancelled.")),
                });
              const clip = encodeWavClip(
                [samples.subarray(piece.start, piece.end)],
                CAPTURE_SAMPLE_RATE_HZ,
              );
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
            },
            transcriptionSignal,
          );
          return applySpelling(text);
        } catch (cause) {
          throwIfVoiceTranscriptionAborted(transcriptionSignal);
          if (isVoiceTranscriptionError(cause)) throw cause;
          throw new VoiceTranscriptionError({
            code: "transcription-failed",
            message: cause instanceof Error ? cause.message : String(cause),
            cause,
          });
        }
      },
    };
  });
}
