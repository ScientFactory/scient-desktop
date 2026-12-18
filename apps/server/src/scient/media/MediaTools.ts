import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as Option from "effect/Option";
import * as Schema from "effect/Schema";

export class MediaToolsError extends Schema.TaggedError<MediaToolsError>()("MediaToolsError", {
  reason: Schema.Literals(["unsupported-platform", "install-failed"]),
  /** A sentence a person can read; never a path or raw process output. */
  message: Schema.String,
}) {}

export interface MediaToolPaths {
  readonly ffmpeg: string;
  readonly ffprobe: string;
  /** `configured`: SERVE_EMU_FFMPEG. `system`: FFmpeg on PATH. `scient`: Scient's own copy. */
  readonly source: "configured" | "system" | "scient";
}

/**
 * FFmpeg and FFprobe for transcription, subtitles, podcasts and voice notes. The computer's own
 * FFmpeg wins; otherwise Scient downloads its pinned audio-only build once, verified by size and
 * SHA-256. See docs/internals/transcription.md.
 */
export class MediaTools extends Context.Service<
  MediaTools,
  {
    /** Scient pins a build for this platform, so `ensure` can succeed without the user's FFmpeg. */
    readonly installable: boolean;
    /** What runs now without downloading anything. */
    readonly current: Effect.Effect<Option.Option<MediaToolPaths>>;
    /** The tools to run, downloading Scient's copy first when the computer has none. */
    readonly ensure: Effect.Effect<MediaToolPaths, MediaToolsError>;
  }
>()("t3/scient/media/MediaTools") {}
