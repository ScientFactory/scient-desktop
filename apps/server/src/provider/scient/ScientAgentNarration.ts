import { type PhononPodcastVoice, PodcastNarrationError } from "@t3tools/contracts";
import { compareSemverVersions } from "@t3tools/shared/semver";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import * as RcMap from "effect/RcMap";
import * as Semaphore from "effect/Semaphore";
import { openPhononWorker } from "./PhononWorker.ts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { prepareScientAgent } from "../../scient/extensions/ProviderPluginCommand.ts";

const isNarrationError = Schema.is(PodcastNarrationError);

const renderPhononPassage = Effect.fn("ScientAgent.renderPhononPassage")(
  function* (
    binary: string,
    env: NodeJS.ProcessEnv,
    cwd: string,
    text: string,
    voice: PhononPodcastVoice,
  ) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const folder = yield* fs.makeTempDirectoryScoped({ directory: cwd, prefix: "narration-" });
    const script = path.join(folder, "passage.txt");
    const wav = path.join(folder, "passage.wav");
    yield* fs.writeFileString(script, text, { mode: 0o600 });
    const command = yield* resolveSpawnCommand(
      binary,
      [
        "say",
        "--model",
        "phonon-31m",
        "--voice",
        voice,
        "--file",
        script,
        "--out",
        wav,
      ],
      { env, extendEnv: false },
    );
    const child = yield* spawner.spawn(
      ChildProcess.make(command.command, command.args, {
        env,
        extendEnv: false,
        shell: command.shell,
        cwd,
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
        forceKillAfter: "1 second",
      }),
    );
    if (Number(yield* child.exitCode) !== 0)
      return yield* new PodcastNarrationError({ detail: "Phonon could not render this passage." });
    const { size } = yield* fs.stat(wav);
    if (size <= 44 || size > 8 * 1024 * 1024)
      return yield* new PodcastNarrationError({ detail: "Phonon returned an invalid passage." });
    return yield* fs.readFile(wav);
  },
  Effect.scoped,
  Effect.timeout("3 minutes"),
  Effect.mapError((cause) =>
    isNarrationError(cause)
      ? cause
      : new PodcastNarrationError({ detail: "Local Phonon narration is unavailable." }),
  ),
);

export const makePhononNarrator = Effect.fn("ScientAgent.makePhononNarrator")(function* (
  binary: string,
  env: NodeJS.ProcessEnv,
  cwd: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const mutex = yield* Semaphore.make(1);
  const workers = yield* RcMap.make({
    idleTimeToLive: "45 seconds",
    lookup: Effect.fn("Phonon.acquireWorker")(function* (_key: "phonon") {
      const agent = yield* prepareScientAgent(binary, env, cwd);
      // 0.2.0 ships this framed worker protocol. Other releases retain their public say command.
      if (compareSemverVersions(agent.version, "0.2.0") < 0)
        return yield* new PodcastNarrationError({
          detail: "Phonon requires Scient Agent 0.2.0 or later.",
        });
      if (agent.version !== "0.2.0")
        return (text: string, voice: PhononPodcastVoice) =>
          renderPhononPassage(agent.resolved, agent.env, cwd, text, voice).pipe(
            Effect.provideService(FileSystem.FileSystem, fs),
            Effect.provideService(Path.Path, path),
            Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          );
      return yield* openPhononWorker(agent.resolved, agent.env, cwd);
    }),
  });
  return Effect.fn("ScientAgent.narratePodcast")(
    function* (text: string, speaker: "first" | "second", voice?: PhononPodcastVoice) {
      const worker = yield* RcMap.get(workers, "phonon");
      return yield* worker(text, voice ?? (speaker === "first" ? "maeve" : "trevor"));
    },
    Effect.timeout("3 minutes"),
    Effect.onError(() => RcMap.invalidate(workers, "phonon")),
    Effect.scoped,
    mutex.withPermits(1),
    Effect.mapError((cause) =>
      isNarrationError(cause)
        ? cause
        : new PodcastNarrationError({ detail: "Local Phonon narration is unavailable." }),
    ),
  );
});
