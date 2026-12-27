import {
  PhononPodcastVoice,
  PodcastNarrationError,
} from "@t3tools/contracts/scient/chatGptDictation";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import * as Effect from "effect/Effect";
import * as Pull from "effect/Pull";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { pcm24kHzWav } from "../../speech/pcm24kHzWav.ts";
import { PODCAST_SPEECH_ROUTES } from "../../speech/podcastVoiceRoutes.ts";

const invalid = () =>
  new PodcastNarrationError({ detail: "Phonon returned an invalid audio frame." });
const encodeRequest = Schema.encodeSync(
  Schema.fromJsonString(
    Schema.Struct({
      type: Schema.Literal("synthesize"),
      modelKey: Schema.Literal(PODCAST_SPEECH_ROUTES.phonon.model),
      id: Schema.String,
      text: Schema.String,
      voice: PhononPodcastVoice,
    }),
  ),
);
const decodeHeader = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      type: Schema.String,
      id: Schema.String,
      sampleRate: Schema.optionalKey(Schema.Number),
      $pcm: Schema.optionalKey(Schema.String),
    }),
  ),
);

export const openPhononWorker = Effect.fn("ScientAgent.openPhononWorker")(function* (
  binary: string,
  env: NodeJS.ProcessEnv,
  cwd: string,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const command = yield* resolveSpawnCommand(binary, ["__omp_worker_tts"], {
    env,
    extendEnv: false,
  });
  const child = yield* spawner.spawn(
    ChildProcess.make(command.command, command.args, {
      env,
      extendEnv: false,
      shell: command.shell,
      cwd,
      stdin: { stream: "pipe", endOnDone: false },
      stdout: "pipe",
      stderr: "ignore",
      forceKillAfter: "1 second",
    }),
  );
  const pull = yield* Stream.toPull(child.stdout);
  let remaining: Buffer = Buffer.alloc(0);
  const read = Effect.fn("Phonon.read")(function* (size: number) {
    const bytes = Buffer.allocUnsafe(size);
    let offset = 0;
    while (offset < size) {
      if (!remaining.length) {
        const chunks = yield* pull.pipe(Pull.catchDone(() => Effect.fail(invalid())));
        remaining = Buffer.concat(chunks);
        continue;
      }
      const copied = remaining.copy(bytes, offset, 0, Math.min(size - offset, remaining.length));
      remaining = remaining.subarray(copied);
      offset += copied;
    }
    return bytes;
  });
  let sequence = 0;
  return Effect.fn("Phonon.synthesize")(function* (text: string, voice: PhononPodcastVoice) {
    const id = String(++sequence);
    const json = Buffer.from(
      encodeRequest({
        type: "synthesize",
        modelKey: PODCAST_SPEECH_ROUTES.phonon.model,
        id,
        text,
        voice,
      }),
    );
    const frame = Buffer.alloc(5 + json.length);
    frame.writeUInt32LE(1 + json.length);
    json.copy(frame, 5);
    yield* Stream.run(Stream.make(frame), child.stdin);
    while (true) {
      const length = (yield* read(4)).readUInt32LE();
      if (length < 2 || length > 16 * 1024 * 1024) return yield* invalid();
      const body = yield* read(length);
      const audio = body[0] === 1;
      if ((audio && length < 6) || (!audio && body[0] !== 0)) return yield* invalid();
      const start = audio ? 5 : 1;
      const end = audio ? start + body.readUInt32LE(1) : length;
      if (end > length) return yield* invalid();
      const header = decodeHeader(body.toString("utf8", start, end));
      if (header._tag === "None" || header.value.id !== id) return yield* invalid();
      if (!audio && header.value.type === "progress") continue;
      if (header.value.type === "error")
        return yield* new PodcastNarrationError({
          detail: "Phonon could not render this passage.",
        });
      const size = length - end;
      if (
        !audio ||
        header.value.type !== "audio" ||
        header.value.$pcm !== "pcm" ||
        header.value.sampleRate !== 24000 ||
        size === 0 ||
        size % 4 !== 0
      )
        return yield* invalid();
      const pcm = Buffer.allocUnsafe(size / 2);
      for (let i = 0; i < size; i += 4) {
        const value = body.readFloatLE(end + i);
        pcm.writeInt16LE(Math.round(Math.max(-1, Math.min(1, value)) * 32767), i / 2);
      }
      return pcm24kHzWav(pcm);
    }
  });
});
