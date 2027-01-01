/**
 * Grok narration with the user's Grok sign-in: Scient Agent's `auth-gateway stdio` holds the
 * sign-in, so Scient sends it one speech request per passage and never sees the credential.
 */
import { PodcastNarrationError } from "@t3tools/contracts/scient/chatGptDictation";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Pull from "effect/Pull";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { PODCAST_SPEECH_ROUTES } from "../../speech/podcastVoiceRoutes.ts";
import { SCIENT_AGENT_CONFIG_FILES_ENV } from "./ScientAgentHostConfig.ts";

/** A passage's MP3, base64 in one JSON line. */
const MAX_LINE_CHARACTERS = 16 * 1024 * 1024;
/**
 * The gateway walks the user's `retry.fallbackChains` when a model fails, so a rate-limited
 * Grok sign-in could be billed to an xAI key. This overlay keeps its speech on the sign-in.
 */
const SIGN_IN_ONLY_CONFIG_FILE = "scient-grok-speech.yml";
const SIGN_IN_ONLY_CONFIG = [
  "# Scient writes this file for Grok narration: speak with the Grok sign-in alone.",
  "retry:",
  "  modelFallback: false",
  "",
].join("\n");

const GatewayResponse = Schema.Struct({
  id: Schema.optionalKey(Schema.Union([Schema.Number, Schema.String, Schema.Null])),
  ready: Schema.optionalKey(Schema.Boolean),
  status: Schema.optionalKey(Schema.Number),
  body: Schema.optionalKey(Schema.Unknown),
  encoding: Schema.optionalKey(Schema.String),
});
const decodeResponse = Schema.decodeUnknownOption(Schema.fromJsonString(GatewayResponse));
const encodeRequest = Schema.encodeSync(
  Schema.fromJsonString(
    Schema.Struct({
      id: Schema.Number,
      path: Schema.Literal("/v1/audio/speech"),
      body: Schema.Struct({
        model: Schema.Literal(PODCAST_SPEECH_ROUTES.grok.model),
        input: Schema.String,
        voice: Schema.String,
        response_format: Schema.Literal("mp3"),
      }),
    }),
  ),
);

const failure = (detail: string) => new PodcastNarrationError({ detail });
const unavailable = () => failure("Grok narration through Scient Agent is unavailable.");

/** What the user can do about a gateway answer that is not audio. */
function grokFailure(status: number) {
  if (status === 401 || status === 403)
    return failure("Sign in to Grok in Scient Agent to narrate with Grok.");
  if (status === 429) return failure("Grok is limiting speech right now. Try again in a moment.");
  return failure("Grok could not narrate this passage.");
}

/** Starts the gateway and returns a function that speaks one passage at a time. */
export const openGrokGateway = Effect.fn("ScientAgent.openGrokGateway")(function* (
  binary: string,
  env: NodeJS.ProcessEnv,
  cwd: string,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const overlay = path.join(cwd, SIGN_IN_ONLY_CONFIG_FILE);
  yield* fs
    .writeFileString(overlay, SIGN_IN_ONLY_CONFIG, { mode: 0o600 })
    .pipe(Effect.mapError(unavailable));
  const configFiles = env[SCIENT_AGENT_CONFIG_FILES_ENV];
  const gatewayEnv = {
    ...env,
    [SCIENT_AGENT_CONFIG_FILES_ENV]: configFiles
      ? configFiles + (path.sep === "\\" ? ";" : ":") + overlay
      : overlay,
  };
  const command = yield* resolveSpawnCommand(binary, ["auth-gateway", "stdio"], {
    env: gatewayEnv,
    extendEnv: false,
  });
  const child = yield* spawner.spawn(
    ChildProcess.make(command.command, command.args, {
      env: gatewayEnv,
      extendEnv: false,
      shell: command.shell,
      cwd,
      stdin: { stream: "pipe", endOnDone: false },
      stdout: "pipe",
      stderr: "ignore",
      forceKillAfter: "1 second",
    }),
  );
  const pull = yield* Stream.toPull(
    child.stdout.pipe(Stream.decodeText(), Stream.splitLines, Stream.filter(Boolean)),
  );
  const lines: string[] = [];
  const nextLine = Effect.fn("GrokGateway.nextLine")(function* () {
    while (lines.length === 0)
      lines.push(...(yield* pull.pipe(Pull.catchDone(() => Effect.fail(unavailable())))));
    const line = lines.shift()!;
    return line.length > MAX_LINE_CHARACTERS ? yield* unavailable() : line;
  });
  const ready = decodeResponse(yield* nextLine());
  if (ready._tag === "None" || ready.value.ready !== true) return yield* unavailable();

  let sequence = 0;
  return Effect.fn("GrokGateway.speak")(function* (text: string, speaker: "first" | "second") {
    const id = ++sequence;
    const request = encodeRequest({
      id,
      path: "/v1/audio/speech",
      body: {
        model: PODCAST_SPEECH_ROUTES.grok.model,
        input: text,
        voice: PODCAST_SPEECH_ROUTES.grok.voices[speaker],
        response_format: "mp3",
      },
    });
    yield* Stream.run(Stream.make(new TextEncoder().encode(request + "\n")), child.stdin);
    while (true) {
      const response = decodeResponse(yield* nextLine());
      if (response._tag === "None") continue;
      // The gateway answers a request it could not read without its ID; only this one is in flight.
      if (response.value.id == null && response.value.status !== undefined)
        return yield* unavailable();
      if (response.value.id !== id) continue;
      const { status, body, encoding } = response.value;
      if (status !== 200) return yield* grokFailure(status ?? 0);
      if (encoding !== "base64" || typeof body !== "string" || body.length === 0)
        return yield* unavailable();
      return new Uint8Array(Buffer.from(body, "base64"));
    }
  });
});
