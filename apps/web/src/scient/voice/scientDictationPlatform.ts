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
import { type DictationInput } from "@t3tools/contracts/scient/chatGptDictation";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type ServerProvider } from "@t3tools/contracts/server";
import { type SpeechTranscriptionOptions } from "@t3tools/contracts/speech";
import { VoiceTranscriptionLanguage } from "@t3tools/contracts/voice";
import * as Schema from "effect/Schema";
import { msg } from "gt-react";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { createBrowserPcmCapture } from "../../speech/browserPcmCapture";
import { readEnvironmentProviders } from "../../state/environments";
import {
  chatGptDictationChoices,
  chatGptDictationReadiness,
  type ChatGptDictationTarget,
  cloudDictationChoicesCommand,
  dictationCommand,
  makeDictationTranscriber,
  SIGN_IN_TO_DICTATE_MESSAGE,
  type VoiceJobTranscriber,
} from "./chatGptDictation";
import type { ScientDictationContext, ScientDictationDestination } from "./dictationDestination";
import {
  DictationPieceStream,
  isVoiceTranscriptionError,
  LastingDictationError,
  needsChatGptSignIn,
} from "./dictationPieces";
import {
  DictationRecovery,
  type DictationRecoveryDraft,
  settleDictationRecovery,
} from "./dictationRecovery";
import { encodeWavClip } from "./voiceWavEncoder";

/** The capture worklet's output rate. */
const CAPTURE_SAMPLE_RATE_HZ = 16_000;
/** How often a piece waiting for its ChatGPT sign-in looks again while the recording continues. */
const SIGN_IN_CHECK_MS = 250;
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
  /** Whether what it was frozen for can send with these providers. */
  readonly canSendNow: (providers: readonly ServerProvider[] | undefined) => boolean;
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
  /** What the press was for, frozen when it happened; read once, before the recording's first await. */
  readonly getContext: () => ScientDictationContext | null;
  readonly getMicrophoneId: () => string | Promise<string>;
  readonly onLevel: (level: number) => void;
  readonly onError: (failure: VoiceInputFailure) => void;
  /** The draft a failure's recovery belongs to: the one being dictated into. */
  readonly getDraft: () => DictationRecoveryDraft | null;
  /** Taken when a dictation fails: reports its heard text once it is kept for its draft. */
  readonly keptReport: () => () => void;
  /** How long a failed piece waits before each further try; the default suits real engines. */
  readonly retryDelaysMs?: readonly number[];
}) {
  const pieceOptions = input.retryDelaysMs ? { retryDelaysMs: input.retryDelaysMs } : {};
  const dictations = new Map<string, Dictation>();
  const recordings = new WeakMap<AbortSignal, string>();
  let count = 0;
  let current: {
    readonly uri: string;
    readonly prepared: PreparedVoiceTranscription;
    readonly signal: AbortSignal;
  } | null = null;
  let stopped: string | null = null;
  /**
   * Why the last failure happened, which T3's state carries only as text: a destination that cannot
   * run, or a recording kept until its ChatGPT connection is signed in, whoever saw the sign-out.
   */
  let failure: "unavailable" | "sign-in" | null = null;
  const noteFailure = (cause: unknown) => {
    failure =
      isVoiceTranscriptionError(cause) && cause.code === "unavailable"
        ? "unavailable"
        : needsChatGptSignIn(cause)
          ? "sign-in"
          : null;
  };
  const consented = () => {
    if (!input.hasAudioConsent())
      throw new VoiceTranscriptionError({
        code: "cancelled",
        ...translatableMessage(msg("Voice transcription was cancelled.")),
      });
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
    // What the recording is for is frozen before anything is awaited: an engine, or the ChatGPT
    // connections it may use. Nothing later sends it anywhere else.
    const { destination } = input;
    const pressed = input.getContext();
    const waitsForSignIn =
      destination.kind === "chatgpt" &&
      !pressed?.chatGptInstanceId &&
      pressed?.chatGptWait === "pending";
    // A destination that cannot run fails the press here, before anything is recorded.
    const selection = waitsForSignIn ? null : dictationSelection(destination, pressed);
    const engine =
      selection?.kind === "cloud"
        ? makeDictationTranscriber(runDictation, destination.environmentId, selection)
        : null;
    let target: ChatGptDictationTarget | null =
      destination.kind !== "chatgpt"
        ? null
        : selection?.kind === "chatgpt"
          ? { eligible: [selection.instanceId], active: null }
          : (pressed?.chatGptTarget ?? { eligible: null, active: null });
    /** Where those connections stand; automatic's are fixed by the first listing it sees. */
    const readiness = (providers: readonly ServerProvider[] | undefined) => {
      if (target?.eligible === null && providers)
        target = { ...target, eligible: chatGptDictationChoices(providers) };
      return chatGptDictationReadiness(providers, target ?? { eligible: [], active: null });
    };
    const canSendNow = (providers: readonly ServerProvider[] | undefined) =>
      target === null || readiness(providers).kind === "ready";
    const recording = recordings.get(signal) ?? `${STREAMED_RECORDING}${(count += 1)}`;
    const options = await input.getTranscriptionOptions(signal);
    throwIfVoiceTranscriptionAborted(signal);
    const language = dictationRequestLanguage(options.speechLanguage);
    const applySpelling = options.applySpelling ?? ((text: string) => text);
    // While recording, a piece waits for those connections' sign-in; once it stopped, a sign-in
    // still unknown fails in a way that is tried again.
    let ended = false;
    const ending = Promise.withResolvers<void>();
    const end = () => {
      ended = true;
      ending.resolve();
    };
    /** One per ChatGPT connection a piece was sent to. */
    const connections = new Map<ProviderInstanceId, VoiceJobTranscriber>();
    /**
     * The engine to send a piece to; consent is checked again after every wait, before sending.
     * For ChatGPT, each try asks `readiness` again, the same question Retry's check asks, so it goes
     * to whichever frozen connection can take it now.
     */
    const transcriberNow = async (pieceSignal: AbortSignal): Promise<VoiceJobTranscriber> => {
      for (;;) {
        consented();
        if (engine) return engine;
        const now = readiness(readEnvironmentProviders(destination.environmentId));
        if (now.kind === "ready") {
          const sending =
            connections.get(now.instanceId) ??
            makeDictationTranscriber(runDictation, destination.environmentId, {
              kind: "chatgpt",
              instanceId: now.instanceId,
            });
          connections.set(now.instanceId, sending);
          return sending;
        } else if (now.kind === "signed-out") {
          throw new LastingDictationError({ message: now.message, reason: now.reason });
        } else if (ended) {
          throw new VoiceTranscriptionError({
            code: "transcription-failed",
            ...translatableMessage(
              msg("ChatGPT is still checking its sign-in. Try again in a moment."),
            ),
          });
        } else {
          const { promise: looked, resolve: look } = Promise.withResolvers<void>();
          const stopLooking = () => look();
          const timer = setTimeout(stopLooking, SIGN_IN_CHECK_MS);
          pieceSignal.addEventListener("abort", stopLooking, { once: true });
          await Promise.race([looked, ending.promise]);
          clearTimeout(timer);
          pieceSignal.removeEventListener("abort", stopLooking);
          pieceSignal.throwIfAborted();
        }
      }
    };
    const transcribePiece = async (samples: Float32Array, pieceSignal: AbortSignal) => {
      const sending = await transcriberNow(pieceSignal);
      const clip = encodeWavClip([samples], CAPTURE_SAMPLE_RATE_HZ);
      const result = await sending.transcribe(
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
    const live = new DictationPieceStream(
      CAPTURE_SAMPLE_RATE_HZ,
      transcribePiece,
      signal,
      pieceOptions,
    );
    const dictation: Dictation = {
      pieces: live,
      applySpelling,
      locale,
      recovery: null,
      canSendNow,
    };
    dictations.set(recording, dictation);
    return {
      locale,
      streaming: {
        feed: (pcm: Float32Array) => live.feed(pcm),
        finish: ({ signal: finishSignal }) => {
          end();
          return settle(recording, dictation, finishSignal, () => live.finish(finishSignal));
        },
      },
      // A failed dictation sends only its missing pieces again. A recording that ended before
      // streaming began is read back a second at a time.
      transcribe: async (uri, { signal: transcriptionSignal }) => {
        end();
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
          pieceOptions,
        );
        const readBack: Dictation = {
          pieces: stream,
          applySpelling,
          locale,
          recovery: null,
          canSendNow,
        };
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
        failure = null;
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
    unavailable: (): boolean => failure === "unavailable",
    /** Whether the last failure kept a recording whose ChatGPT connection must be signed in first. */
    signInNeeded: (): boolean => failure === "sign-in",
    /**
     * Whether that recording still cannot use its connection with these providers, as the caller
     * renders them; false once it can, for Retry.
     */
    signInPending: (providers: readonly ServerProvider[] | undefined): boolean => {
      if (failure !== "sign-in") return false;
      for (const dictation of [...dictations.values()].toReversed())
        if (dictation.recovery?.open) return !dictation.canSendNow(providers);
      return false;
    },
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
