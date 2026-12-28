import { MAX_PODCAST_AUDIO_BYTES } from "@t3tools/contracts/project";
import { PodcastNarrationError } from "@t3tools/contracts/scient/chatGptDictation";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { pcm24kHzWav } from "../../speech/pcm24kHzWav.ts";
import { MediaToolUnavailable, runMediaTool } from "../../transcription/subtitleMedia.ts";
import { MediaTools } from "../media/MediaTools.ts";

const pcmBytesPerSecond = 48_000;
const passageSeconds = 125;
const passageLimit = passageSeconds * pcmBytesPerSecond;
const isNarrationError = Schema.is(PodcastNarrationError);
const isToolUnavailable = Schema.is(MediaToolUnavailable);
const wavHeader = pcm24kHzWav(Buffer.alloc(0));

/** FFmpeg's time for audio this long, at a tenth of real time with half a minute to start. */
const ffmpegDeadline = (seconds: number) => Duration.seconds(30 + seconds / 10);

/** The samples of a WAV laid out exactly as `pcm24kHzWav` writes it, which need no decoding. */
function pcm24kHzWavSamples(audio: Uint8Array) {
  const wav = Buffer.from(audio.buffer, audio.byteOffset, audio.byteLength);
  return wav.length >= 44 &&
    wav.compare(wavHeader, 0, 4, 0, 4) === 0 &&
    wav.compare(wavHeader, 8, 40, 8, 40) === 0 &&
    wav.readUInt32LE(4) === wav.length - 8 &&
    wav.readUInt32LE(40) === wav.length - 44
    ? wav.subarray(44)
    : undefined;
}

type Source = (
  consume: (audio: Uint8Array) => Effect.Effect<void, PodcastNarrationError>,
) => Effect.Effect<void, PodcastNarrationError>;

type MediaRunner = (
  command: string,
  args: string[],
  options: { signal: AbortSignal; killSignal: NodeJS.Signals },
) => Promise<unknown>;

export class PodcastMedia extends Context.Service<
  PodcastMedia,
  { readonly encode: (source: Source) => Effect.Effect<Uint8Array, PodcastNarrationError> }
>()("t3/scient/podcast/PodcastMedia") {}

export const make = Effect.fn("PodcastMedia.make")(function* (run: MediaRunner) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const mediaTools = yield* MediaTools;
  const tool = Effect.fn("PodcastMedia.ffmpeg")(
    (
      ffmpeg: string,
      args: string[],
      failures: { readonly failed: string; readonly timedOut: string },
      deadline: Duration.Duration,
    ) =>
      Effect.tryPromise({
        // A stuck FFmpeg may ignore SIGTERM.
        try: (signal) => run(ffmpeg, args, { signal, killSignal: "SIGKILL" }),
        catch: (cause) =>
          new PodcastNarrationError({
            detail: isToolUnavailable(cause)
              ? "FFmpeg is unavailable on the project environment. Install or configure it to generate podcast audio."
              : failures.failed,
          }),
      }).pipe(
        Effect.timeoutOrElse({
          duration: deadline,
          orElse: () => Effect.fail(new PodcastNarrationError({ detail: failures.timedOut })),
        }),
      ),
  );
  const encode = Effect.fn("PodcastMedia.encode")(
    function* (source: Source) {
      // Fail before any narration when FFmpeg is missing, not after the last passage.
      const { ffmpeg } = yield* mediaTools.ensure.pipe(
        Effect.mapError((error) => new PodcastNarrationError({ detail: error.message })),
      );
      yield* tool(
        ffmpeg,
        ["-version"],
        {
          failed: "Could not start FFmpeg for podcast narration.",
          timedOut:
            "FFmpeg did not answer and was stopped. Check the server's FFmpeg and try again.",
        },
        Duration.seconds(15),
      );
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "scient-podcast-audio-" });
      const incoming = path.join(dir, "passage.audio");
      const decoded = path.join(dir, "passage.pcm");
      const combined = path.join(dir, "episode.pcm");
      const output = path.join(dir, "episode.mp3");
      const pcm = yield* fs.open(combined, { flag: "a" });
      let bytes = 0;
      const decode = Effect.fn("PodcastMedia.decode")(function* (audio: Uint8Array) {
        const wave = audio[0] === 82 && audio[1] === 73 && audio[2] === 70 && audio[3] === 70;
        yield* fs.writeFile(incoming, audio);
        yield* tool(
          ffmpeg,
          [
            "-nostdin",
            "-loglevel",
            "error",
            "-xerror",
            "-y",
            "-f",
            wave ? "wav" : "mp3",
            "-i",
            incoming,
            "-map",
            "0:a:0",
            "-ac",
            "1",
            "-ar",
            "24000",
            "-t",
            String(passageSeconds),
            "-f",
            "s16le",
            decoded,
          ],
          {
            failed: "The narrator returned a passage FFmpeg could not decode.",
            timedOut:
              "FFmpeg took too long to decode a narrated passage and was stopped. Check the server's load and try again.",
          },
          ffmpegDeadline(passageSeconds),
        );
        return yield* fs.readFile(decoded);
      });
      const consume = Effect.fn("PodcastMedia.consume")(
        function* (audio: Uint8Array) {
          const chunk = pcm24kHzWavSamples(audio) ?? (yield* decode(audio));
          if (chunk.length >= passageLimit || chunk.length % 2)
            return yield* new PodcastNarrationError({
              detail: "A narrated passage exceeds the audio decoding limit.",
            });
          const data = new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength);
          let start = 0;
          let end = chunk.length;
          while (start < end && Math.abs(data.getInt16(start, true)) <= 98) start += 2;
          if (start === end)
            return yield* new PodcastNarrationError({
              detail: "The narration engine returned silent audio.",
            });
          while (end > start && Math.abs(data.getInt16(end - 2, true)) <= 98) end -= 2;
          const padding = 5760;
          const spoken = chunk.subarray(Math.max(0, start - padding), end + padding);
          bytes += spoken.length;
          if (bytes > Math.floor((MAX_PODCAST_AUDIO_BYTES - 8192) / 12_000) * pcmBytesPerSecond)
            return yield* new PodcastNarrationError({
              detail: "Narration exceeds the project's audio size limit.",
            });
          yield* pcm.writeAll(spoken);
        },
        Effect.mapError((cause) =>
          isNarrationError(cause)
            ? cause
            : new PodcastNarrationError({ detail: "Could not stage a narrated passage." }),
        ),
      );
      yield* source(consume);
      // The input is our own PCM; -xerror stops on any frame FFmpeg cannot read, and an encoder
      // or write failure exits non-zero, so the MP3 needs no separate decode pass.
      yield* tool(
        ffmpeg,
        [
          "-nostdin",
          "-loglevel",
          "error",
          "-xerror",
          "-f",
          "s16le",
          "-ar",
          "24000",
          "-ac",
          "1",
          "-i",
          combined,
          "-codec:a",
          "libmp3lame",
          "-b:a",
          "96k",
          // PodcastJobs writes the single ID3 tag with the actual recording details.
          "-id3v2_version",
          "0",
          output,
        ],
        {
          failed: "Could not encode the podcast MP3.",
          timedOut:
            "FFmpeg took too long to encode the podcast MP3 and was stopped. Check the server's load and try again.",
        },
        ffmpegDeadline(bytes / pcmBytesPerSecond),
      );
      const audio = yield* fs.readFile(output);
      if (audio.length === 0 || audio.length > MAX_PODCAST_AUDIO_BYTES)
        return yield* new PodcastNarrationError({
          detail: "The podcast MP3 is empty or exceeds the audio size limit.",
        });
      return audio;
    },
    Effect.scoped,
    Effect.mapError((cause) =>
      isNarrationError(cause)
        ? cause
        : new PodcastNarrationError({ detail: "Could not stage the podcast audio." }),
    ),
  );
  return PodcastMedia.of({ encode });
});

export const layer = Layer.effect(PodcastMedia, make(runMediaTool));
