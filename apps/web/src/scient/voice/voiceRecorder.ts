// Microphone capture for one dictation, outside React so the recording survives navigation.
//
// The generation guard is the important invariant: a permission prompt or AudioWorklet load may
// resolve after a cancel. A stale generation stops its stream immediately and never creates a
// hidden recording graph.

import { chooseRecordingMicrophone } from "../../speech/browserMicrophones";
import {
  VOICE_WORKLET_PROCESSOR_NAME,
  type VoiceWorkletFlushCommand,
  type VoiceWorkletMessage,
} from "./voiceWorkletProcessor.ts";
import { acquireCurrentMicrophone } from "./voiceMedia.ts";
import { VoicePieceCutter, encodeVoicePiece, type CutVoicePiece } from "./voicePieces.ts";
import { VOICE_CLIP_SAMPLE_RATE_HZ, type VoiceWavClip } from "./voiceWavEncoder.ts";

export type VoiceRecorderErrorKind =
  | "permission-denied"
  | "no-microphone"
  | "device-in-use"
  | "unsupported"
  | "unknown";

const WORKLET_FLUSH_TIMEOUT_MS = 500;

export interface VoiceRecorderOptions {
  readonly onTrackEnded?: () => void;
  readonly onLevel?: (rms: number) => void;
  /** Every frame as it is recorded, for live text. */
  readonly onSamples?: (samples: Float32Array, sampleRate: number) => void;
  /** A stretch of a long recording that is complete; `stop` returns what follows the last one. */
  readonly onPiece?: (piece: CutVoicePiece, sampleRate: number) => void;
}

export interface VoiceRecorder {
  /** Why `start` resolved false; null when it was cancelled. */
  readonly errorKind: VoiceRecorderErrorKind | null;
  /** Resolves true only after the microphone graph is actually recording. */
  start: () => Promise<boolean>;
  /** Flushes the last samples and returns the recording's last piece. */
  stop: () => Promise<VoiceWavClip | null>;
  cancel: () => Promise<void>;
}

interface VoiceAudioSession {
  readonly stream: MediaStream;
  context: AudioContext | null;
  source: MediaStreamAudioSourceNode | null;
  worklet: AudioWorkletNode | null;
  gain: GainNode | null;
  messageHandler: ((event: MessageEvent) => void) | null;
}

function mapGetUserMediaError(error: unknown): VoiceRecorderErrorKind {
  const name = error instanceof Error ? error.name : "";
  switch (name) {
    case "NotAllowedError":
    case "SecurityError":
      return "permission-denied";
    case "NotFoundError":
    case "OverconstrainedError":
      return "no-microphone";
    case "NotReadableError":
    case "AbortError":
      return "device-in-use";
    default:
      return "unknown";
  }
}

export function createVoiceRecorder(options: VoiceRecorderOptions = {}): VoiceRecorder {
  let errorKind: VoiceRecorderErrorKind | null = null;
  let status: "idle" | "starting" | "recording" = "idle";
  let generation = 0;
  let session: VoiceAudioSession | null = null;
  let cutter: VoicePieceCutter | null = null;
  let sampleRate: number = VOICE_CLIP_SAMPLE_RATE_HZ;
  let flushSequence = 0;
  let finalizing: Promise<VoiceWavClip | null> | null = null;
  const flushResolvers = new Map<number, () => void>();

  const flushWorklet = (worklet: AudioWorkletNode): Promise<void> => {
    const requestId = (flushSequence += 1);
    return new Promise((resolve, reject) => {
      const finish = () => {
        clearTimeout(timeout);
        flushResolvers.delete(requestId);
        resolve();
      };
      const timeout = setTimeout(() => {
        flushResolvers.delete(requestId);
        reject(new Error("Audio worklet did not acknowledge flush"));
      }, WORKLET_FLUSH_TIMEOUT_MS);
      flushResolvers.set(requestId, finish);
      const command: VoiceWorkletFlushCommand = { type: "flush", requestId };
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- AudioWorklet MessagePort, not Window.postMessage.
      worklet.port.postMessage(command);
    });
  };

  const teardown = async (ended: VoiceAudioSession): Promise<void> => {
    const { worklet } = ended;
    if (worklet) {
      if (ended.messageHandler) worklet.port.removeEventListener("message", ended.messageHandler);
      ended.messageHandler = null;
      worklet.port.close();
      worklet.disconnect();
      ended.worklet = null;
    }
    ended.source?.disconnect();
    ended.source = null;
    ended.gain?.disconnect();
    ended.gain = null;
    for (const track of ended.stream.getTracks()) track.stop();
    const { context } = ended;
    ended.context = null;
    if (context && context.state !== "closed") await context.close().catch(() => undefined);
    if (session === ended) session = null;
  };

  const finalize = (keepAudio: boolean): Promise<VoiceWavClip | null> => {
    if (finalizing) return finalizing;
    generation += 1;
    const run = (async () => {
      const ended = session;
      let flushFailed = false;
      if (ended) {
        if (keepAudio && ended.worklet) {
          try {
            await flushWorklet(ended.worklet);
          } catch {
            // A closed worklet port must never strand the microphone or authorize a partial Send.
            flushFailed = true;
          }
        }
        await teardown(ended);
      }
      for (const resolve of flushResolvers.values()) resolve();
      const recorded = cutter;
      cutter = null;
      status = "idle";
      const last = keepAudio ? recorded?.finish() : null;
      if (flushFailed) {
        if (last) options.onPiece?.(last, sampleRate);
        throw new Error("Voice worklet flush failed");
      }
      return last ? encodeVoicePiece(last, sampleRate) : null;
    })().finally(() => {
      finalizing = null;
    });
    finalizing = run;
    return run;
  };

  const start = async (): Promise<boolean> => {
    if (status !== "idle") return false;
    const current = (generation += 1);
    const isCurrent = () => current === generation;
    const failed = (kind: VoiceRecorderErrorKind) => {
      errorKind = kind;
      status = "idle";
      return false;
    };
    errorKind = null;
    const media = typeof navigator !== "undefined" ? navigator.mediaDevices : undefined;
    const AudioContextCtor = typeof window !== "undefined" ? window.AudioContext : undefined;
    if (!media || typeof media.getUserMedia !== "function" || AudioContextCtor === undefined)
      return failed("unsupported");

    status = "starting";
    let stream: MediaStream | null;
    try {
      const microphoneId = await chooseRecordingMicrophone();
      if (!isCurrent()) return false;
      stream = await acquireCurrentMicrophone(media, isCurrent, microphoneId);
    } catch (error) {
      return isCurrent() ? failed(mapGetUserMediaError(error)) : false;
    }
    if (!stream) return false;
    const opened: VoiceAudioSession = {
      stream,
      context: null,
      source: null,
      worklet: null,
      gain: null,
      messageHandler: null,
    };
    session = opened;
    for (const track of stream.getAudioTracks?.() ?? []) {
      track.addEventListener?.(
        "ended",
        () => {
          if (session === opened) options.onTrackEnded?.();
        },
        { once: true },
      );
    }

    try {
      const context = new AudioContextCtor({ sampleRate: VOICE_CLIP_SAMPLE_RATE_HZ });
      opened.context = context;
      const rate = context.sampleRate;
      sampleRate = rate;
      await context.audioWorklet.addModule(
        new URL("scient-voice-worklet.js", document.baseURI).href,
      );
      if (context.state === "suspended") await context.resume();
      if (!isCurrent() || session !== opened) {
        await teardown(opened);
        return false;
      }
      if (stream.getAudioTracks?.().some((track) => track.readyState === "ended")) {
        await teardown(opened);
        return isCurrent() ? failed("no-microphone") : false;
      }
      const pieces = new VoicePieceCutter(rate, (piece) => options.onPiece?.(piece, rate));
      cutter = pieces;
      const source = context.createMediaStreamSource(stream);
      opened.source = source;
      const worklet = new AudioWorkletNode(context, VOICE_WORKLET_PROCESSOR_NAME);
      opened.worklet = worklet;
      opened.messageHandler = (event: MessageEvent) => {
        const message = event.data as VoiceWorkletMessage | undefined;
        if (!message) return;
        if (message.type === "flushed") {
          flushResolvers.get(message.requestId)?.();
          return;
        }
        options.onSamples?.(message.samples, rate);
        pieces.push(message.samples);
        options.onLevel?.(message.rms);
      };
      worklet.port.addEventListener("message", opened.messageHandler);
      worklet.port.start();

      const gain = context.createGain();
      gain.gain.value = 0;
      opened.gain = gain;
      source.connect(worklet);
      worklet.connect(gain);
      gain.connect(context.destination);
      status = "recording";
      return true;
    } catch {
      await teardown(opened);
      if (!isCurrent()) return false;
      cutter = null;
      return failed("unknown");
    }
  };

  return {
    get errorKind() {
      return errorKind;
    },
    start,
    stop: () => finalize(true),
    cancel: async () => {
      generation += 1;
      // Nothing may join a recording that is being discarded, even while a stop flushes it.
      await finalize(false);
    },
  };
}
