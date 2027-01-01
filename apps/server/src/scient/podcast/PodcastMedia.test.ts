// oxlint-disable effecttsgo/node-builtin-import -- The fake runner reads FFmpeg's input in Promise land.
import * as NodeFSP from "node:fs/promises";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import { pcm24kHzWav } from "../../speech/pcm24kHzWav.ts";
import { MediaToolUnavailable, runMediaTool } from "../../transcription/subtitleMedia.ts";
import { MediaTools, MediaToolsError, type MediaToolPaths } from "../media/MediaTools.ts";
import { PodcastMedia, layer, make } from "./PodcastMedia.ts";

type MediaRunner = Parameters<typeof make>[0];

const hostTools: MediaToolPaths = {
  ffmpeg: process.env.SERVE_EMU_FFMPEG?.trim() || "ffmpeg",
  ffprobe: "ffprobe",
  source: "system",
};
/** The host's FFmpeg, as CI and developer machines have it. */
const hostMediaTools = Layer.succeed(
  MediaTools,
  MediaTools.of({
    installable: false,
    current: Effect.succeedSome(hostTools),
    ensure: Effect.succeed(hostTools),
  }),
);
const testServices = Layer.mergeAll(NodeServices.layer, hostMediaTools);

/** Quiet lead-in and tail around a tone, so trimming has something to cut. */
function narratedPcm() {
  const pcm = Buffer.alloc(48_000);
  for (let offset = 9_600; offset < 38_400; offset += 2)
    pcm.writeInt16LE(Math.round(Math.sin(offset / 10) * 6000), offset);
  return pcm;
}

it.live("encodes the server's PCM narration into a decodable MP3", () =>
  Effect.gen(function* () {
    const media = yield* PodcastMedia;
    const audio = yield* media.encode((consume) => consume(pcm24kHzWav(narratedPcm())));
    expect(audio.length).toBeGreaterThan(100);
  }).pipe(Effect.provide(layer.pipe(Layer.provide(testServices)))),
);

it.live("stages a server WAV without decoding it, as FFmpeg would decode it", () =>
  Effect.gen(function* () {
    /** The FFmpeg runs and the PCM handed to the final encode. */
    const stage = (passage: Uint8Array) =>
      Effect.gen(function* () {
        const runs: string[][] = [];
        let staged: Buffer | undefined;
        const media = yield* make(async (command, args, options) => {
          runs.push(args);
          if (args.includes("libmp3lame"))
            staged = await NodeFSP.readFile(args[args.indexOf("-i") + 1]!);
          return runMediaTool(command, args, options);
        });
        yield* media.encode((consume) => consume(passage));
        return { runs, staged };
      });
    const plain = pcm24kHzWav(narratedPcm());
    // A LIST chunk ahead of the samples is valid WAV but not the server's layout, so FFmpeg decodes it.
    const list = Buffer.alloc(12);
    list.write("LIST");
    list.writeUInt32LE(4, 4);
    list.write("INFO", 8);
    const tagged = Buffer.concat([plain.subarray(0, 36), list, plain.subarray(36)]);
    tagged.writeUInt32LE(tagged.length - 8, 4);

    const direct = yield* stage(plain);
    const decoded = yield* stage(tagged);
    const decodes = (runs: string[][]) => runs.filter((args) => args.includes("-map")).length;
    expect(decodes(direct.runs)).toBe(0);
    expect(decodes(decoded.runs)).toBe(1);
    expect(direct.staged?.length).toBeGreaterThan(0);
    expect(direct.staged?.length).toBeLessThan(48_000);
    expect(direct.staged?.equals(decoded.staged!)).toBe(true);
  }).pipe(Effect.provide(testServices)),
);

it.effect("stops an FFmpeg run that outlasts its deadline", () =>
  Effect.gen(function* () {
    let killedWith: string | undefined;
    const running = Promise.withResolvers<void>();
    const run: MediaRunner = async (_command, args, options) => {
      if (args[0] === "-version") return;
      const { promise, reject } = Promise.withResolvers<never>();
      running.resolve();
      options.signal.addEventListener("abort", () => {
        killedWith = options.killSignal;
        reject(options.signal.reason);
      });
      return promise;
    };
    const media = yield* make(run);
    const encoding = yield* media
      .encode((consume) => consume(pcm24kHzWav(narratedPcm())))
      .pipe(Effect.flip, Effect.forkChild);
    yield* Effect.promise(() => running.promise);
    yield* TestClock.adjust("29 seconds");
    expect(encoding.pollUnsafe()).toBeUndefined();
    yield* TestClock.adjust("2 seconds");
    const error = yield* Fiber.join(encoding);
    expect(error.detail).toBe(
      "FFmpeg took too long to encode the podcast MP3 and was stopped. Check the server's load and try again.",
    );
    expect(killedWith).toBe("SIGKILL");
  }).pipe(Effect.provide(testServices)),
);

it.effect("reports a missing FFmpeg before narrating anything", () =>
  Effect.gen(function* () {
    let narrated = false;
    const media = yield* make(() =>
      Promise.reject(new MediaToolUnavailable({ message: "The server could not run ffmpeg." })),
    );
    const error = yield* media
      .encode(() => Effect.sync(() => void (narrated = true)))
      .pipe(Effect.flip);
    expect(error.detail).toBe(
      "FFmpeg is unavailable on the project environment. Install or configure it to generate podcast audio.",
    );
    expect(narrated).toBe(false);
  }).pipe(Effect.provide(testServices)),
);

it.effect("reports audio tools Scient could not install before narrating anything", () =>
  Effect.gen(function* () {
    let narrated = false;
    const media = yield* make(runMediaTool);
    const error = yield* media
      .encode(() => Effect.sync(() => void (narrated = true)))
      .pipe(Effect.flip);
    expect(error.detail).toBe("Scient could not download its audio tools.");
    expect(narrated).toBe(false);
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        NodeServices.layer,
        Layer.succeed(
          MediaTools,
          MediaTools.of({
            installable: true,
            current: Effect.succeedNone,
            ensure: Effect.fail(
              new MediaToolsError({
                reason: "install-failed",
                message: "Scient could not download its audio tools.",
              }),
            ),
          }),
        ),
      ),
    ),
  ),
);
