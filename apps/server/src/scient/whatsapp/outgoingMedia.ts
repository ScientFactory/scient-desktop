/**
 * Turns a file into one WhatsApp shows inline: an iPhone photo into a JPEG, a MOV or an animated
 * GIF into an MP4, any audio into a voice note, a picture into a sticker. Uses what the computer
 * already has (macOS's own converters, or its FFmpeg); Scient's own FFmpeg reads audio only. A
 * file that can't be converted is left as it is, and then goes as a document.
 */
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { runMediaTool } from "../../transcription/subtitleMedia.ts";
import { MediaTools } from "../media/MediaTools.ts";

const PHOTO = /^\.(?:heic|heif|avif|webp|tiff?|bmp)$/iu;
const VIDEO = /^\.(?:mov|m4v|webm|mkv|avi|gif)$/iu;
/** A phone video at the size limit takes well under this; past it the original goes instead. */
const TIMEOUT = Duration.minutes(3);

class ConversionFailed extends Schema.TaggedError<ConversionFailed>()("ConversionFailed", {
  cause: Schema.Defect(),
}) {}

export type OutgoingKind = "voice" | "photo" | "video" | "sticker";

/** What a file should become before it is sent; undefined when WhatsApp takes it as it is. */
export function conversionFor(
  extension: string,
  as?: "voice" | "sticker",
): OutgoingKind | undefined {
  if (as === "voice") return "voice";
  // A WebP is taken to be a sticker already: wacli checks its size and says what is wrong.
  if (as === "sticker") return /^\.webp$/iu.test(extension) ? undefined : "sticker";
  if (PHOTO.test(extension)) return "photo";
  return VIDEO.test(extension) ? "video" : undefined;
}

type Command = readonly [program: string, args: string[]];

const ffmpegArgs = (kind: OutgoingKind, source: string, target: string) => [
  "-v",
  "error",
  "-y",
  "-protocol_whitelist",
  "file,pipe",
  "-i",
  source,
  ...{
    voice: ["-vn", "-ac", "1", "-ar", "48000", "-c:a", "libopus", "-b:a", "32k", "-f", "ogg"],
    photo: ["-frames:v", "1", "-q:v", "2"],
    sticker: [
      "-frames:v",
      "1",
      "-vf",
      "scale=512:512:force_original_aspect_ratio=decrease,format=rgba,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000",
      "-c:v",
      "libwebp",
      "-quality",
      "75",
    ],
    video: [
      "-map",
      "0:v:0",
      "-map",
      "0:a:0?",
      "-vf",
      "scale=w='min(1920,iw)':h='min(1920,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2",
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-crf",
      "21",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-movflags",
      "+faststart",
    ],
  }[kind],
  target,
];

const EXTENSION = { voice: ".ogg", photo: ".jpg", video: ".mp4", sticker: ".webp" } as const;

export const makeOutgoingMedia = Effect.fn("WhatsApp.makeOutgoingMedia")(function* (
  run: typeof runMediaTool = runMediaTool,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const mediaTools = yield* MediaTools;
  const platform = yield* HostProcess.Platform;

  /** The converted file inside `directory`, or undefined when nothing here could convert it. */
  return Effect.fn("WhatsApp.convertOutgoing")(function* (
    kind: OutgoingKind,
    source: string,
    directory: string,
  ) {
    const target = path.join(directory, `converted${EXTENSION[kind]}`);
    const tools = Option.getOrUndefined(yield* mediaTools.current);
    const commands: Command[] = [];
    // macOS reads its own photo format best, orientation included.
    if (platform === "darwin" && kind === "photo")
      commands.push(["/usr/bin/sips", ["-s", "format", "jpeg", source, "--out", target]]);
    if (tools && tools.source !== "scient")
      commands.push([tools.ffmpeg, ffmpegArgs(kind, source, target)]);
    if (platform === "darwin" && kind === "video")
      commands.push([
        "/usr/bin/avconvert",
        ["--preset", "Preset1920x1080", "--source", source, "--output", target, "--replace"],
      ]);
    for (const [program, args] of commands) {
      const converted = yield* Effect.tryPromise({
        // A stuck converter may ignore SIGTERM.
        try: (signal) => run(program, args, { signal, killSignal: "SIGKILL" }),
        catch: (cause) => new ConversionFailed({ cause }),
      }).pipe(
        Effect.timeout(TIMEOUT),
        Effect.andThen(fileSystem.stat(target)),
        Effect.map((info) => info.type === "File" && info.size > 0),
        Effect.catch((cause) =>
          Effect.logInfo("whatsapp: a file could not be converted", {
            kind,
            tool: path.basename(program),
            reason: cause._tag,
          }).pipe(Effect.as(false)),
        ),
      );
      if (converted) return target;
    }
    return undefined;
  });
});
