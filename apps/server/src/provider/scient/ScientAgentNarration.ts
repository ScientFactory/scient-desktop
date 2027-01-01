import {
  type PhononPodcastVoice,
  PodcastNarrationError,
} from "@t3tools/contracts/scient/chatGptDictation";
import { GROK_SPEECH_VERSION } from "@t3tools/shared/podcastDocument";
import { compareSemverVersions } from "@t3tools/shared/semver";
import * as Effect from "effect/Effect";
import * as RcMap from "effect/RcMap";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { prepareScientAgent } from "../../scient/extensions/ProviderPluginCommand.ts";
import { phononPodcastVoice } from "../../speech/podcastVoiceRoutes.ts";
import {
  OmpExecutableBusyError,
  OmpExecutableGate,
  canonicalOmpExecutablePath,
} from "../omp/OmpExecutableGate.ts";
import { openGrokGateway } from "./GrokSpeechGateway.ts";
import { openPhononWorker } from "./PhononWorker.ts";

/** The first Scient Agent release whose `__omp_worker_tts` speaks the framed stdio protocol. */
const PHONON_WORKER_VERSION = "0.2.0";

const isNarrationError = Schema.is(PodcastNarrationError);
const isBusyError = Schema.is(OmpExecutableBusyError);

interface NarratorOptions<Worker, E, R> {
  readonly minimumVersion: string;
  readonly tooOld: string;
  readonly unavailable: string;
  readonly timedOut: string;
  readonly open: (agent: {
    readonly resolved: string;
    readonly env: NodeJS.ProcessEnv;
  }) => Effect.Effect<Worker, E, R>;
}

/**
 * Serves one passage at a time from a Scient Agent worker started on first use. The worker
 * leases the executable, so it closes shortly after the last passage, or after the passage in
 * progress once an update asks for the executable; the next passage starts on the new binary.
 */
const makeNarrator = Effect.fn("ScientAgent.makeNarrator")(function* <Worker, E, R>(
  binary: string,
  env: NodeJS.ProcessEnv,
  cwd: string,
  options: NarratorOptions<Worker, E, R>,
) {
  const gate = yield* OmpExecutableGate;
  const mutex = yield* Semaphore.make(1);
  const toNarrationError = (cause: unknown) =>
    isNarrationError(cause)
      ? cause
      : new PodcastNarrationError({
          detail: isBusyError(cause) ? cause.detail : options.unavailable,
        });
  const workers: RcMap.RcMap<"worker", Worker, PodcastNarrationError> = yield* RcMap.make({
    idleTimeToLive: "5 seconds",
    lookup: Effect.fn("ScientAgent.startNarrationWorker")(function* (key: "worker") {
      const agent = yield* prepareScientAgent(binary, env, cwd);
      if (compareSemverVersions(agent.version, options.minimumVersion) < 0)
        return yield* new PodcastNarrationError({ detail: options.tooOld });
      // Detached: invalidating an idle worker closes this scope, which would await this fiber.
      yield* gate
        .activationRequested(yield* canonicalOmpExecutablePath(agent.resolved))
        .pipe(Effect.andThen(Effect.forkDetach(RcMap.invalidate(workers, key))), Effect.forkScoped);
      return yield* options.open(agent);
    }, Effect.mapError(toNarrationError)),
  });
  return (use: (worker: Worker) => Effect.Effect<Uint8Array, unknown>) =>
    RcMap.get(workers, "worker").pipe(
      Effect.flatMap(use),
      Effect.onError(() => RcMap.invalidate(workers, "worker")),
      Effect.scoped,
      mutex.withPermits(1),
      Effect.timeoutOrElse({
        duration: "3 minutes",
        orElse: () => Effect.fail(new PodcastNarrationError({ detail: options.timedOut })),
      }),
      Effect.mapError(toNarrationError),
    );
});

export const makePhononNarrator = Effect.fn("ScientAgent.makePhononNarrator")(function* (
  binary: string,
  env: NodeJS.ProcessEnv,
  cwd: string,
) {
  const narrate = yield* makeNarrator(binary, env, cwd, {
    minimumVersion: PHONON_WORKER_VERSION,
    tooOld: "Phonon requires Scient Agent 0.2.0 or later.",
    unavailable: "Local Phonon narration is unavailable.",
    timedOut: "Local Phonon narration took too long. Try again.",
    open: (agent) => openPhononWorker(agent.resolved, agent.env, cwd),
  });
  return Effect.fn("ScientAgent.narratePodcast")(function* (
    text: string,
    speaker: "first" | "second",
    voice?: PhononPodcastVoice,
  ) {
    return yield* narrate((synthesize) => synthesize(text, phononPodcastVoice(speaker, voice)));
  });
});

/** Narrates a passage with the user's Grok sign-in through Scient Agent. */
export const makeGrokNarrator = Effect.fn("ScientAgent.makeGrokNarrator")(function* (
  binary: string,
  env: NodeJS.ProcessEnv,
  cwd: string,
) {
  const narrate = yield* makeNarrator(binary, env, cwd, {
    minimumVersion: GROK_SPEECH_VERSION,
    tooOld: "Grok narration requires Scient Agent 0.2.0 or later.",
    unavailable: "Grok narration through Scient Agent is unavailable.",
    timedOut: "Grok narration took too long. Try again.",
    open: (agent) => openGrokGateway(agent.resolved, agent.env, cwd),
  });
  return Effect.fn("ScientAgent.narrateWithGrok")(function* (
    text: string,
    speaker: "first" | "second",
  ) {
    return yield* narrate((speak) => speak(text, speaker));
  });
});
