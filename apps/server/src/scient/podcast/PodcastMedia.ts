// @effect-diagnostics processEnvInEffect:off - Uses the same host FFmpeg setting as transcription jobs.
import { MAX_PODCAST_AUDIO_BYTES, PodcastNarrationError } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { runMediaTool } from "../../transcription/subtitleMedia.ts";

const pcmBytesPerSecond = 48_000;
const passageLimit = 125 * pcmBytesPerSecond;
const isNarrationError = Schema.is(PodcastNarrationError);

type Source = (
  consume: (audio: Uint8Array) => Effect.Effect<void, PodcastNarrationError>,
) => Effect.Effect<void, PodcastNarrationError>;

export class PodcastMedia extends Context.Service<
  PodcastMedia,
  { readonly encode: (source: Source) => Effect.Effect<Uint8Array, PodcastNarrationError> }
>()("t3/scient/podcast/PodcastMedia") {}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const ffmpeg = process.env.SERVE_EMU_FFMPEG?.trim() || "ffmpeg";
  const tool = Effect.fn("PodcastMedia.ffmpeg")((args: string[], failure: string) =>
    Effect.tryPromise({
      try: (signal) => runMediaTool(ffmpeg, args, { signal }),
      catch: (cause) =>
        new PodcastNarrationError({
          detail:
            typeof cause === "object" &&
            cause !== null &&
            "_tag" in cause &&
            cause._tag === "MediaToolUnavailable"
              ? "FFmpeg is unavailable on the project environment. Install or configure it to generate podcast audio."
              : failure,
        }),
    }),
  );
  const encode = Effect.fn("PodcastMedia.encode")(
    function* (source: Source) {
      yield* tool(["-version"], "Could not start FFmpeg for podcast narration.");
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "scient-podcast-audio-" });
      const incoming = path.join(dir, "passage.audio");
      const decoded = path.join(dir, "passage.pcm");
      const combined = path.join(dir, "episode.pcm");
      const output = path.join(dir, "episode.mp3");
      const pcm = yield* fs.open(combined, { flag: "a" });
      let bytes = 0;
      const consume = Effect.fn("PodcastMedia.consume")(
        function* (audio: Uint8Array) {
          const wave = audio[0] === 82 && audio[1] === 73 && audio[2] === 70 && audio[3] === 70;
          yield* fs.writeFile(incoming, audio);
          yield* tool(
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
              "125",
              "-f",
              "s16le",
              decoded,
            ],
            "The narrator returned a passage FFmpeg could not decode.",
          );
          const chunk = yield* fs.readFile(decoded);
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
      yield* tool(
        [
          "-nostdin",
          "-loglevel",
          "error",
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
          output,
        ],
        "Could not encode the podcast MP3.",
      );
      const audio = yield* fs.readFile(output);
      if (audio.length === 0 || audio.length > MAX_PODCAST_AUDIO_BYTES)
        return yield* new PodcastNarrationError({
          detail: "The podcast MP3 is empty or exceeds the audio size limit.",
        });
      yield* tool(
        ["-nostdin", "-loglevel", "error", "-xerror", "-i", output, "-f", "null", "-"],
        "The rendered podcast MP3 could not be decoded.",
      );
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

export const layer = Layer.effect(PodcastMedia, make);
