// Text shown while the user is still speaking. It is provisional: it never enters the draft, and
// any failure here only stops the preview, never the recording.

import type { SpeechStreamText } from "@t3tools/contracts/speech";
import type { VoiceTranscriptionLanguage } from "@t3tools/contracts/voice";

import { PcmResampler } from "../../speech/pcmResampler.ts";
import { joinVoicePieces } from "./voicePieces.ts";

export interface VoiceLiveStream {
  /** 16 kHz mono. */
  readonly feed: (samples: Float32Array) => void;
  readonly finish: () => Promise<string>;
  readonly cancel: () => void;
}

/** Resolves null where the engine or this hardware cannot keep up with speech. */
export type OpenVoiceLiveStream = (input: {
  readonly language: VoiceTranscriptionLanguage | undefined;
  readonly signal: AbortSignal;
  readonly onText: (text: SpeechStreamText) => void;
}) => Promise<VoiceLiveStream | null>;

/** Speech waiting for the model to load; past this the preview would only trail the speaker. */
const MAX_WAITING_SAMPLES = 60 * 16_000;

export class VoiceLiveText {
  private readonly controller = new AbortController();
  private resampler: PcmResampler | null = null;
  private stream: VoiceLiveStream | null = null;
  private waiting: Float32Array[] = [];
  private waitingSamples = 0;
  /** Text of the stretches whose stream has been replaced, in order. */
  private readonly earlier: string[] = [];
  private current = "";
  private generation = 0;
  private ended = false;

  constructor(
    private readonly open: OpenVoiceLiveStream,
    private readonly language: VoiceTranscriptionLanguage | undefined,
    private readonly onChange: (text: string) => void,
  ) {
    void this.connect();
  }

  feed(samples: Float32Array, sampleRate: number): void {
    if (this.ended) return;
    this.resampler ??= new PcmResampler(sampleRate);
    const pcm = this.resampler.push(samples);
    if (this.stream) {
      this.stream.feed(pcm);
      return;
    }
    this.waiting.push(pcm);
    this.waitingSamples += pcm.length;
    if (this.waitingSamples > MAX_WAITING_SAMPLES) this.stop();
  }

  /** Continues with a fresh stream, so a long recording never grows one without limit. */
  nextPiece(): void {
    const { stream } = this;
    if (this.ended || !stream) return;
    const index = this.earlier.length;
    this.earlier.push(this.current);
    this.current = "";
    this.stream = null;
    void stream.finish().then(
      (text) => {
        if (this.ended) return;
        this.earlier[index] = text;
        this.publish();
      },
      () => undefined,
    );
    void this.connect();
  }

  stop(): void {
    if (this.ended) return;
    this.ended = true;
    this.waiting = [];
    this.controller.abort();
    this.stream?.cancel();
    this.stream = null;
  }

  private async connect(): Promise<void> {
    const generation = (this.generation += 1);
    const stream = await this.open({
      language: this.language,
      signal: this.controller.signal,
      onText: ({ committed, tentative }) => {
        if (this.ended || generation !== this.generation) return;
        this.current = committed + tentative;
        this.publish();
      },
    }).catch(() => null);
    if (this.ended || !stream) {
      stream?.cancel();
      this.stop();
      return;
    }
    this.stream = stream;
    for (const pcm of this.waiting) stream.feed(pcm);
    this.waiting = [];
    this.waitingSamples = 0;
  }

  private publish(): void {
    this.onChange(joinVoicePieces([...this.earlier, this.current]));
  }
}
