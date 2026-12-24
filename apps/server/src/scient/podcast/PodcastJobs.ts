// oxlint-disable effecttsgo/node-builtin-import -- MP3 identity needs nanosecond ctime, which Effect's stat omits.
import * as NodeCrypto from "node:crypto";
import type * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";

import {
  MAX_PODCAST_AUDIO_BYTES,
  MAX_PODCAST_SCRIPT_CHARACTERS,
  MAX_PODCAST_TRANSCRIPT_CHARACTERS,
  PodcastJobState,
  PodcastNarrationEngine,
  DesktopPodcastRecording,
  type PodcastJobEvent,
  type ProjectPodcastJobInput,
  type ProjectSubscribePodcastJobsInput,
} from "@t3tools/contracts/project";
import {
  PodcastNarrationError,
  supportsPodcastLanguage,
} from "@t3tools/contracts/scient/chatGptDictation";
import {
  WorkspaceEntryChangeError,
  type WorkspaceEntryTransferItem,
} from "@t3tools/contracts/scient/workspaceEntryChanges";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  isPodcastScriptError,
  podcastScriptText,
  splitPodcastPassages,
} from "@t3tools/shared/podcastDialogue";
import {
  canNarrateWithGrok,
  defaultEpisode,
  formatPodcastDocument,
  podcastStemForTitle,
  readPodcastDocument,
  type EpisodeSettings,
  type PodcastDocument,
} from "@t3tools/shared/podcastDocument";
import { pairPodcastFiles } from "@t3tools/shared/podcastFiles";
import { tagPodcastRecording } from "@t3tools/shared/podcastRecording";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Latch from "effect/Latch";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { ServerConfig } from "../../config.ts";
import { ProjectStoreV2 } from "../../orchestration-v2/ProjectStore.ts";
import { ProviderInstanceRegistry } from "../../provider/ProviderInstanceRegistry.ts";
import { CloudEngines } from "../../transcription/CloudEngines.ts";
import { WorkspaceFileSystem } from "../../workspace/WorkspaceFileSystem.ts";
import { WorkspaceEntries } from "../../workspace/WorkspaceEntries.ts";
import type { AccountSessionScope } from "../accounts/AccountsService.ts";
import { workspaceEntryDisposition } from "../workspace/WorkspaceEntryPolicy.ts";
import { revisionForBytes } from "../workspace/WorkspaceFileMutations.ts";
import { inspectGuardedFile } from "../workspace/RetainedFileMutation.ts";
import { narratePodcastPassage } from "./narratePodcastPassage.ts";
import { PodcastMedia } from "./PodcastMedia.ts";
import { podcastRecording, podcastSpeakerRoute } from "./podcastRecording.ts";
import { saveWorkspacePodcast } from "./saveWorkspacePodcast.ts";
import {
  PodcastRead,
  type PodcastCreate,
  type PodcastEdit,
  type PodcastEpisode,
  type PodcastList,
  type PodcastListResult,
  type PodcastProject,
  type PodcastStart,
} from "./podcastEpisodeSchemas.ts";

const FileIdentity = Schema.Struct({
  size: Schema.String,
  mtimeNs: Schema.String,
  ctimeNs: Schema.String,
  dev: Schema.String,
  ino: Schema.String,
});
type FileIdentity = typeof FileIdentity.Type;
const JobRecord = Schema.fromJsonString(
  Schema.Struct({
    format: Schema.Literal(1),
    versionId: Schema.optionalKey(Schema.String),
    transcriptRevision: Schema.String,
    audioRevision: Schema.optionalKey(Schema.String),
    /** The published MP3 as last verified, so status can trust it without reading it. */
    audioIdentity: Schema.optionalKey(FileIdentity),
    narrator: Schema.Union([PodcastNarrationEngine, DesktopPodcastRecording]),
    state: PodcastJobState,
  }),
);
type Record = typeof JobRecord.Type;
type Target = Pick<ProjectPodcastJobInput, "stem" | "versionId">;
type StartTarget = Target & {
  readonly transcript: string;
  readonly audio?: Uint8Array;
  readonly requireSaved?: boolean;
};
type Root = { readonly projectId: ProjectId; readonly cwd: string };
const decodeRecord = Schema.decodeUnknownEffect(JobRecord);
const encodeRecord = Schema.encodeEffect(JobRecord);
const bytes = (text: string) => new TextEncoder().encode(text);
const digest = (text: string) => revisionForBytes(bytes(text)).slice("sha256:".length);
const failure = (detail: string) => new PodcastNarrationError({ detail });
const isNarrationError = Schema.is(PodcastNarrationError);
const audioFile = (stem: string) => `Podcasts/${stem}.mp3`;
const scriptFile = (stem: string) => `Podcasts/${stem}.md`;
const stemFromScript = (path: string) => path.slice("Podcasts/".length, -3);
const stemFromEpisodeFile = (path: string) => /^Podcasts\/([^/\\]+)\.(?:md|mp3)$/iu.exec(path)?.[1];
const episodeTitle = (stem: string) => stem.replace(/__[a-f0-9]{8}$/u, "");
const isPodcastRead = Schema.is(PodcastRead);
const readyState = (state: PodcastJobState, stem: string): PodcastJobState => {
  const {
    audioStaged: _,
    message: __,
    invalidScript: ___,
    canFallbackToKokoro: ____,
    ...rest
  } = state;
  return { ...rest, phase: "ready", audioPath: audioFile(stem) };
};

const identityOf = (info: NodeFS.BigIntStats): FileIdentity => ({
  size: String(info.size),
  mtimeNs: String(info.mtimeNs),
  ctimeNs: String(info.ctimeNs),
  dev: String(info.dev),
  ino: String(info.ino),
});
const sameIdentity = (a: FileIdentity, b: FileIdentity | undefined) =>
  b !== undefined &&
  a.size === b.size &&
  a.mtimeNs === b.mtimeNs &&
  a.ctimeNs === b.ctimeNs &&
  a.dev === b.dev &&
  a.ino === b.ino;

const DAY_MS = 24 * 60 * 60 * 1000;
// A job republishes its staged audio when started again; after a week nobody is coming back.
const STAGE_RETENTION_MS = 7 * DAY_MS;
const RECORD_RETENTION_MS = 30 * DAY_MS;
const HASH_SLICE_BYTES = 1 << 20;
/** Hashes in slices so an hour of audio does not hold the event loop. */
const audioRevision = Effect.fnUntraced(function* (audio: Uint8Array) {
  const hash = NodeCrypto.createHash("sha256");
  for (let offset = 0; offset < audio.byteLength; offset += HASH_SLICE_BYTES) {
    hash.update(audio.subarray(offset, offset + HASH_SLICE_BYTES));
    yield* Effect.yieldNow;
  }
  return `sha256:${hash.digest("hex")}`;
});

/** One permit per key; a key's semaphore lives only while someone holds or awaits it. */
function keyedPermits() {
  const permits = new Map<string, { readonly semaphore: Semaphore.Semaphore; users: number }>();
  return (key: string) =>
    <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      Effect.suspend(() => {
        const permit = permits.get(key) ?? { semaphore: Semaphore.makeUnsafe(1), users: 0 };
        permit.users += 1;
        permits.set(key, permit);
        return permit.semaphore.withPermit(effect).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              permit.users -= 1;
              if (permit.users === 0) permits.delete(key);
            }),
          ),
        );
      });
}

/** A subscriber's unread events: the latest per episode and whether files changed. */
type Subscriber = {
  readonly jobs: Map<string, PodcastJobEvent>;
  episodes: boolean;
  readonly pending: Latch.Latch;
};

function episodeSettings(
  input: typeof PodcastCreate.Type | typeof PodcastEdit.Type,
  previous: EpisodeSettings,
): EpisodeSettings {
  return {
    ...previous,
    language: input.language ?? previous.language,
    length: input.targetMinutes === undefined ? previous.length : `${input.targetMinutes}`,
    hosts: input.speakers ?? previous.hosts,
    ...(input.phononVoice ? { phononVoice: input.phononVoice } : {}),
    ...(input.secondPhononVoice ? { secondPhononVoice: input.secondPhononVoice } : {}),
  };
}

export class PodcastJobs extends Context.Service<
  PodcastJobs,
  {
    readonly execute: (
      input: ProjectPodcastJobInput,
    ) => Effect.Effect<PodcastJobState | null, PodcastNarrationError>;
    readonly guardEpisodeMove: <A, E, R>(
      cwd: string,
      items: readonly WorkspaceEntryTransferItem[],
      move: Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E | WorkspaceEntryChangeError, R>;
    /** Starts with an `episodes` event, then carries the project's job and episode-file changes. */
    readonly subscribe: (
      input: ProjectSubscribePodcastJobsInput,
    ) => Effect.Effect<Stream.Stream<PodcastJobEvent>, PodcastNarrationError, Scope.Scope>;
    readonly create: (
      project: PodcastProject,
      input: typeof PodcastCreate.Type,
    ) => Effect.Effect<typeof PodcastEpisode.Type, PodcastNarrationError>;
    readonly list: (
      project: PodcastProject,
      input: typeof PodcastList.Type,
    ) => Effect.Effect<typeof PodcastListResult.Type, PodcastNarrationError>;
    readonly read: (
      project: PodcastProject,
      input: typeof PodcastRead.Type,
    ) => Effect.Effect<typeof PodcastEpisode.Type, PodcastNarrationError>;
    readonly edit: (
      project: PodcastProject,
      input: typeof PodcastEdit.Type,
    ) => Effect.Effect<typeof PodcastEpisode.Type, PodcastNarrationError>;
    readonly startSaved: (
      project: PodcastProject,
      input: typeof PodcastStart.Type,
      actor: AccountSessionScope,
    ) => Effect.Effect<PodcastJobState | null, PodcastNarrationError>;
    readonly savedJob: (
      project: PodcastProject,
      action: "status" | "cancel",
      input: typeof PodcastRead.Type,
    ) => Effect.Effect<PodcastJobState | null, PodcastNarrationError>;
  }
>()("t3/scient/podcast/PodcastJobs") {}

const make = Effect.gen(function* () {
  const projects = yield* ProjectStoreV2;
  const files = yield* WorkspaceFileSystem;
  const entries = yield* WorkspaceEntries;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig;
  const providers = yield* ProviderInstanceRegistry;
  const cloud = yield* CloudEngines;
  const media = yield* PodcastMedia;
  const random = yield* SecureRandom.SecureRandom;
  const scope = yield* Scope.Scope;
  // Each episode's job record and narrated audio are the server's own, outside any project.
  const storageRoot = path.join(config.stateDir, "podcasts");
  // Start, cancel and every saved transition of one output file happen one at a time.
  const episodeLock = keyedPermits();
  // One narration at a time per engine; other engines and projects proceed.
  const engineLane = keyedPermits();
  type Active = { record: Record; fiber?: Fiber.Fiber<void, never>; cancelled?: true };
  const running = new Map<string, Active>();
  const subscribers = new Map<ProjectId, Set<Subscriber>>();

  const notify = (projectId: ProjectId, event: PodcastJobEvent) =>
    Effect.sync(() => {
      const listening = [...(subscribers.get(projectId) ?? [])];
      for (const subscriber of listening) {
        if (event.type === "episodes") subscriber.episodes = true;
        else {
          const key = `${event.stem}\0${event.versionId ?? ""}`;
          subscriber.jobs.delete(key);
          subscriber.jobs.set(key, event);
        }
      }
      // Opening a latch can resume its reader at once, so every buffer is current first.
      for (const subscriber of listening) subscriber.pending.openUnsafe();
    });
  const emitJob = (
    root: Root,
    stem: string,
    versionId: string | undefined,
    state: PodcastJobState,
  ) => notify(root.projectId, { type: "job", stem, ...(versionId ? { versionId } : {}), state });
  const emitEpisodes = (root: Root) => notify(root.projectId, { type: "episodes" });

  const projectRoot = Effect.fn("PodcastJobs.projectRoot")(function* (projectId: ProjectId) {
    const project = yield* projects
      .get(projectId)
      .pipe(Effect.mapError(() => failure("Could not find the podcast project.")));
    if (project._tag === "None") return yield* failure("The podcast project is unavailable.");
    return { projectId, cwd: project.value.workspaceRoot } satisfies Root;
  });

  // Settled once the startup sweep ends, however it ends.
  const swept = Deferred.makeUnsafe<void>();
  const afterSweep = Deferred.await(swept);

  const episodeDirectory = (cwd: string, stem: string) =>
    path.join(storageRoot, digest(cwd), digest(stem));
  const recordPath = (cwd: string, stem: string) =>
    path.join(episodeDirectory(cwd, stem), "record.json");
  const stagePath = (cwd: string, stem: string, jobId: string) =>
    path.join(episodeDirectory(cwd, stem), `${jobId}.mp3`);
  /** Staged audio and unfinished writes in the episode's folder; never its record. */
  const stagedNames = (cwd: string, stem: string) =>
    afterSweep.pipe(
      Effect.andThen(fs.readDirectory(episodeDirectory(cwd, stem))),
      Effect.map((names) => names.filter((name) => !name.startsWith("record.json"))),
      Effect.orElseSucceed((): string[] => []),
    );
  /** Removes this episode's staged audio, except the named job's. */
  const removeStages = Effect.fn("PodcastJobs.removeStages")(function* (
    cwd: string,
    stem: string,
    keepJobId?: string,
  ) {
    for (const name of yield* stagedNames(cwd, stem))
      if (name !== `${keepJobId}.mp3`)
        yield* fs.remove(path.join(episodeDirectory(cwd, stem), name)).pipe(Effect.ignore);
  });
  /** Owner-only folders and files whatever the umask; a write replaces the file in one step. */
  const writePrivate = Effect.fn("PodcastJobs.writePrivate")(function* (
    cwd: string,
    stem: string,
    name: string,
    data: Uint8Array,
  ) {
    yield* afterSweep;
    const episode = episodeDirectory(cwd, stem);
    yield* fs.makeDirectory(config.stateDir, { recursive: true });
    for (const directory of [storageRoot, path.dirname(episode), episode]) {
      yield* fs.makeDirectory(directory, { mode: 0o700 }).pipe(
        Effect.catchIf(
          (error) => error.reason._tag === "AlreadyExists",
          () => Effect.void,
        ),
      );
      yield* fs.chmod(directory, 0o700);
    }
    const target = path.join(episode, name);
    const temporary = `${target}.${yield* random.uuidV4()}.tmp`;
    yield* Effect.gen(function* () {
      const file = yield* fs.open(temporary, { flag: "wx", mode: 0o600 });
      yield* fs.chmod(temporary, 0o600);
      yield* file.writeAll(data);
      yield* file.sync;
    }).pipe(
      Effect.scoped,
      Effect.andThen(fs.rename(temporary, target)),
      Effect.onError(() => fs.remove(temporary).pipe(Effect.ignore)),
    );
  });
  const writeStage = (cwd: string, stem: string, jobId: string, audio: Uint8Array) =>
    writePrivate(cwd, stem, `${jobId}.mp3`, audio).pipe(
      Effect.mapError(() => failure("Could not stage the podcast audio.")),
    );
  const readStaged = Effect.fn("PodcastJobs.readStaged")(
    function* (cwd: string, stem: string, record: Record) {
      yield* afterSweep;
      const staged = stagePath(cwd, stem, record.state.jobId);
      const info = yield* fs.stat(staged).pipe(Effect.option);
      if (info._tag === "None") return null;
      const size = Number(info.value.size);
      const audio =
        info.value.type === "File" && size > 0 && size <= MAX_PODCAST_AUDIO_BYTES
          ? yield* fs.readFile(staged)
          : undefined;
      if (!audio || (yield* audioRevision(audio)) !== record.audioRevision)
        return yield* failure(
          "The staged podcast audio changed. The project files were preserved.",
        );
      return audio;
    },
    Effect.mapError((cause) =>
      isNarrationError(cause) ? cause : failure("Could not read the staged podcast audio."),
    ),
  );

  const readRecord = Effect.fn("PodcastJobs.readRecord")(
    function* (cwd: string, stem: string) {
      yield* afterSweep;
      const contents = yield* fs.readFileString(recordPath(cwd, stem)).pipe(
        Effect.catchIf(
          (error) => error.reason._tag === "NotFound",
          () => Effect.succeed(null),
        ),
      );
      return contents === null ? null : yield* decodeRecord(contents);
    },
    Effect.mapError(() => failure("Could not read this episode’s narration record.")),
  );

  const persist = Effect.fn("PodcastJobs.persist")(
    function* (cwd: string, stem: string, record: Record) {
      yield* writePrivate(cwd, stem, "record.json", bytes(yield* encodeRecord(record)));
    },
    Effect.mapError(() => failure("Could not save this episode’s narration record.")),
  );

  const keepWarning = (error: PlatformError.PlatformError) =>
    error.reason._tag === "NotFound"
      ? Effect.void
      : Effect.logWarning("Could not clear old podcast job files", error);
  /** Drops staged audio older than a week, then the folder once all it holds is a month old. */
  const sweepEpisode = Effect.fnUntraced(function* (directory: string, now: number) {
    let recent = false;
    for (const name of yield* fs.readDirectory(directory)) {
      const file = path.join(directory, name);
      const { mtime } = yield* fs.stat(file);
      const elapsed = now - (Option.getOrUndefined(mtime)?.getTime() ?? now);
      // Removals finish before the gate opens, even when shutdown interrupts the sweep.
      if (name !== "record.json" && elapsed > STAGE_RETENTION_MS)
        yield* Effect.uninterruptible(fs.remove(file));
      else recent ||= elapsed <= RECORD_RETENTION_MS;
    }
    if (!recent) yield* Effect.uninterruptible(fs.remove(directory, { recursive: true }));
  }, Effect.catch(keepWarning));
  // Runs once at startup; job storage waits for it, so it never removes what a new job wrote.
  const sweep = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    for (const project of yield* fs.readDirectory(storageRoot)) {
      const projectDirectory = path.join(storageRoot, project);
      for (const episode of yield* fs
        .readDirectory(projectDirectory)
        .pipe(Effect.orElseSucceed((): string[] => [])))
        yield* sweepEpisode(path.join(projectDirectory, episode), now);
      // Left while any episode remains.
      yield* fs.remove(projectDirectory).pipe(Effect.ignore);
    }
  }).pipe(
    Effect.catch(keepWarning),
    Effect.ensuring(Deferred.succeed(swept, undefined)),
    Effect.withSpan("PodcastJobs.sweep"),
  );
  // Starting at once installs the finalizer that opens the gate before the scope can close.
  yield* Effect.forkIn(sweep, scope, { startImmediately: true });

  const inspect = Effect.fn("PodcastJobs.inspect")(
    function* (cwd: string, relativePath: string, expectedBytes: Uint8Array = new Uint8Array()) {
      const target = yield* files.inspectWriteTarget({ cwd, relativePath, expectedBytes });
      if (target.traversesSymlink)
        return yield* failure(
          `Cannot publish a podcast through a linked file or folder (${relativePath}).`,
        );
      return target.existingContents;
    },
    (effect, _, relativePath, _expectedBytes?: Uint8Array) =>
      Effect.mapError(effect, (cause) =>
        isNarrationError(cause)
          ? cause
          : failure(`Could not check ${relativePath} in the project.`),
      ),
  );

  /** Hashes the file through one descriptor; the identity is that descriptor's. */
  const hashedIdentity = Effect.fn("PodcastJobs.hashedIdentity")(
    function* (absolutePath: string) {
      const inspected = yield* Effect.tryPromise({
        try: () => inspectGuardedFile(absolutePath),
        catch: () => failure("Could not check the saved podcast MP3."),
      });
      return inspected && { revision: inspected.revision, identity: identityOf(inspected.stat) };
    },
    Effect.mapError(() => failure("Could not check the saved podcast MP3.")),
  );

  /** The MP3's identity while it still holds the record's audio; read only after it changed. */
  const publishedAudio = Effect.fn("PodcastJobs.publishedAudio")(function* (
    cwd: string,
    stem: string,
    record: Record,
  ) {
    if (!record.audioRevision) return null;
    const absolutePath = yield* files
      .resolveEntryPath({ cwd, relativePath: audioFile(stem) })
      .pipe(Effect.mapError(() => failure("Could not check the saved podcast MP3.")));
    const info = yield* Effect.promise(() =>
      NodeFSP.lstat(absolutePath.absolutePath, { bigint: true }).catch(() => null),
    );
    if (!info?.isFile()) return null;
    const identity = identityOf(info);
    if (sameIdentity(identity, record.audioIdentity)) return record.audioIdentity!;
    if (info.size === 0n || info.size > BigInt(MAX_PODCAST_AUDIO_BYTES)) return null;
    const hashed = yield* hashedIdentity(absolutePath.absolutePath);
    return hashed?.revision === record.audioRevision ? hashed.identity : null;
  });

  /** The record, with the MP3's current identity, while the saved script and MP3 are its recording. */
  const publishedRecord = Effect.fn("PodcastJobs.publishedRecord")(
    function* (cwd: string, stem: string, record: Record) {
      if (!record.audioRevision) return null;
      const transcript = yield* files.readFile({
        cwd,
        relativePath: scriptFile(stem),
        allowMissing: true,
      });
      if (transcript.revision !== record.transcriptRevision || transcript.truncated) return null;
      const identity = yield* publishedAudio(cwd, stem, record);
      if (!identity) return null;
      return identity === record.audioIdentity ? record : { ...record, audioIdentity: identity };
    },
    Effect.mapError((cause) =>
      isNarrationError(cause) ? cause : failure("Could not check the saved podcast transcript."),
    ),
  );

  /** Whether a verified recording's record or staged audio still needs settling. */
  const unsettled = Effect.fn("PodcastJobs.unsettled")(function* (
    root: Root,
    stem: string,
    original: Record,
    verified: Record,
  ) {
    const { state } = original;
    return (
      verified !== original ||
      state.phase !== "ready" ||
      state.audioStaged !== undefined ||
      state.message !== undefined ||
      state.audioPath !== audioFile(stem) ||
      (yield* stagedNames(root.cwd, stem)).length > 0
    );
  });

  /** Records a verified recording as ready and drops its leftover staged audio. Holds the lock. */
  const settle = Effect.fn("PodcastJobs.settle")(function* (
    root: Root,
    stem: string,
    original: Record,
    verified: Record,
  ) {
    const state = readyState(verified.state, stem);
    if (!(yield* unsettled(root, stem, original, verified))) return state;
    yield* persist(root.cwd, stem, { ...verified, state });
    yield* removeStages(root.cwd, stem);
    if (original.state.phase !== "ready") yield* emitJob(root, stem, verified.versionId, state);
    return state;
  });

  const saveScript = Effect.fn("PodcastJobs.saveScript")(function* (
    root: Root,
    relativePath: string,
    transcript: string,
    createOnly = false,
  ) {
    if (transcript.length > MAX_PODCAST_TRANSCRIPT_CHARACTERS)
      return yield* failure("The script and its metadata exceed the podcast file limit.");
    const contents = bytes(transcript);
    const match = yield* inspect(root.cwd, relativePath, contents);
    if (match === "matching" && !createOnly) return;
    if (match !== "absent")
      return yield* failure(
        "A script already exists at this episode’s path. Reopen it or save as a new version.",
      );
    yield* files
      .createBinaryFile({ cwd: root.cwd, relativePath, bytes: contents, rejectSymlinks: true })
      .pipe(Effect.mapError(() => failure("Could not save the script in the project.")));
    yield* emitEpisodes(root);
  });

  const episodeKey = (cwd: string, stem: string) => cwd + "\0" + stem;
  const scriptMoved = () =>
    failure(
      "The saved podcast script changed or moved. Restore the matching script to retry the save.",
    );
  const requireSavedScript = Effect.fn("PodcastJobs.requireSavedScript")(function* (
    cwd: string,
    stem: string,
    transcript: string,
  ) {
    if ((yield* inspect(cwd, scriptFile(stem), bytes(transcript))) !== "matching")
      return yield* scriptMoved();
  });

  const guardEpisodeMove: PodcastJobs["Service"]["guardEpisodeMove"] = (cwd, items, move) => {
    const stems = new Set(
      items.flatMap(({ from, to }) =>
        [stemFromEpisodeFile(from), stemFromEpisodeFile(to)].flatMap((stem) =>
          stem === undefined ? [] : [stem],
        ),
      ),
    );
    const blocked = (message: string) =>
      new WorkspaceEntryChangeError({ failure: "failed", message });
    const check = Effect.gen(function* () {
      for (const stem of stems) {
        if (running.has(episodeKey(cwd, stem)))
          return yield* failure("Wait for podcast narration or saving to finish before moving it.");
        const record = yield* readRecord(cwd, stem);
        if (!record?.audioRevision) continue;
        const script = yield* files.readFile({
          cwd,
          relativePath: scriptFile(stem),
          allowMissing: true,
        });
        if (script.truncated || script.revision !== record.transcriptRevision) continue;
        const published = yield* publishedAudio(cwd, stem, record);
        if (!published && (yield* stagedNames(cwd, stem)).includes(`${record.state.jobId}.mp3`))
          return yield* failure("Retry saving the staged podcast audio before moving the episode.");
        if (
          published &&
          items.some(({ from }) => from === scriptFile(stem)) &&
          !items.some(({ from }) => from.toLowerCase() === audioFile(stem).toLowerCase())
        )
          return yield* failure(
            "The podcast audio finished saving. Refresh the episode before moving it.",
          );
      }
    }).pipe(
      Effect.mapError((error) =>
        blocked(
          isNarrationError(error)
            ? error.message
            : "Could not check whether the podcast is saving.",
        ),
      ),
    );
    // Acquire keys in a consistent order and hold them until the paired move completes.
    return [...stems]
      .toSorted()
      .reduceRight(
        (operation, stem) => operation.pipe(episodeLock(episodeKey(cwd, stem))),
        check.pipe(Effect.andThen(move)),
      );
  };
  // A caller naming a version is asking about that version only, not an unversioned job.
  const otherVersion = (target: Target, record: Record) =>
    target.versionId !== undefined && target.versionId !== record.versionId;

  const status = Effect.fn("PodcastJobs.status")(function* (root: Root, target: Target) {
    const key = episodeKey(root.cwd, target.stem);
    const active = running.get(key);
    // Another version's job is not this one's; its record is not either.
    if (active && !otherVersion(target, active.record)) return active.record.state;
    const record = yield* readRecord(root.cwd, target.stem);
    if (!record || otherVersion(target, record)) return null;
    const verified = yield* publishedRecord(root.cwd, target.stem, record);
    if (verified) {
      if (!(yield* unsettled(root, target.stem, record, verified)))
        return readyState(record.state, target.stem);
      const settled = yield* Effect.gen(function* () {
        const now = running.get(key);
        if (now) return { state: otherVersion(target, now.record) ? null : now.record.state };
        const latest = yield* readRecord(root.cwd, target.stem);
        if (
          latest?.state.jobId !== record.state.jobId ||
          latest.audioRevision !== record.audioRevision
        )
          return { state: null };
        // Recheck the path and script under the lock. The just-verified identity avoids
        // hashing the same MP3 twice when only its filesystem identity changed.
        const current = yield* publishedRecord(root.cwd, target.stem, {
          ...latest,
          ...(verified.audioIdentity ? { audioIdentity: verified.audioIdentity } : {}),
        });
        return current ? { state: yield* settle(root, target.stem, latest, current) } : undefined;
      }).pipe(Effect.uninterruptible, episodeLock(key));
      if (settled) return settled.state;
    }
    const { audioPath: _, audioStaged: __, ...state } = record.state;
    const staged =
      record.audioRevision !== undefined &&
      (yield* stagedNames(root.cwd, target.stem)).includes(`${state.jobId}.mp3`);
    const recoverable = staged ? { ...state, audioStaged: true } : state;
    if (state.phase === "failed" || state.phase === "stopped") return recoverable;
    return {
      ...recoverable,
      phase: "interrupted" as const,
      message:
        state.phase === "ready"
          ? "The saved MP3 and script no longer match this recording."
          : "Narration was interrupted. Retry from the saved script.",
    };
  });

  const cancel = Effect.fn("PodcastJobs.cancel")(function* (root: Root, target: Target) {
    const key = episodeKey(root.cwd, target.stem);
    const stopped = yield* Effect.gen(function* () {
      const active = running.get(key);
      if (!active) return undefined;
      // A stale view of another version never stops this job.
      if (otherVersion(target, active.record)) return null;
      // Publishing has begun: it finishes, and a cancel sees it saving.
      if (active.record.state.phase === "saving") return active.record.state;
      // Saved before anything changes: if it fails, the job runs on and the cancel fails.
      const record = {
        ...active.record,
        state: { ...active.record.state, phase: "stopped" as const },
      };
      yield* persist(root.cwd, target.stem, record);
      active.cancelled = true;
      active.record = record;
      running.delete(key);
      if (active.fiber) yield* Effect.forkIn(Fiber.interrupt(active.fiber), scope);
      yield* emitJob(root, target.stem, record.versionId, record.state);
      return record.state;
    }).pipe(Effect.uninterruptible, episodeLock(key));
    return stopped === undefined ? yield* status(root, target) : stopped;
  });

  /** Publishes matching staged audio, or narrates with the engine `narrator` resolves. Holds the lock. */
  const start = Effect.fn("PodcastJobs.start")(function* (
    root: Root,
    target: StartTarget,
    narratorFor: Effect.Effect<Record["narrator"] | undefined, PodcastNarrationError>,
    agent: AccountSessionScope | undefined,
  ) {
    const { cwd } = root;
    const { transcript, stem } = target;
    const key = episodeKey(cwd, stem);
    const versionId = readPodcastDocument(transcript)?.scriptVersionId;
    if (target.versionId !== undefined && target.versionId !== versionId)
      return yield* failure("This script is not the version of the episode it names.");
    if (target.requireSaved) yield* requireSavedScript(cwd, stem, transcript);
    const transcriptRevision = revisionForBytes(bytes(transcript));
    const active = running.get(key);
    if (active) {
      if (transcriptRevision !== active.record.transcriptRevision)
        return yield* failure(
          "An active narration job is using a different revision of this script.",
        );
      return active.record.state;
    }
    const previous = yield* readRecord(cwd, stem);
    const recording =
      previous?.transcriptRevision === transcriptRevision && previous.audioRevision
        ? previous
        : undefined;
    if (recording) {
      const verified = yield* publishedRecord(cwd, stem, recording);
      if (verified) return yield* settle(root, stem, recording, verified);
    }
    const staged = recording ? yield* readStaged(cwd, stem, recording) : null;
    const mustAlreadyExist = target.requireSaved || staged !== null || (recording && versionId);
    if (mustAlreadyExist && !target.requireSaved) yield* requireSavedScript(cwd, stem, transcript);
    if ((yield* inspect(cwd, audioFile(stem))) !== "absent") {
      // Only this recording may already be there; then its script is what is missing.
      const identity = recording ? yield* publishedAudio(cwd, stem, recording) : null;
      if (!recording || !identity)
        return yield* failure(
          "An MP3 already exists at this episode’s path. Move it aside or save the changed script as a new version.",
        );
      if (!mustAlreadyExist) yield* saveScript(root, scriptFile(stem), transcript);
      const restored = yield* publishedRecord(cwd, stem, { ...recording, audioIdentity: identity });
      if (!restored)
        return yield* failure("The podcast files changed while the script was being restored.");
      return yield* settle(root, stem, recording, restored);
    }
    const narrator = staged ? recording!.narrator : yield* narratorFor;
    // Publishing only saves audio already narrated; any synthesis needs a narrator from the caller.
    if (!narrator)
      return yield* failure("The staged MP3 is missing or belongs to a different script.");
    if (
      narrator.provider !== "desktop" &&
      !supportsPodcastLanguage(narrator.provider, narrator.language)
    )
      return yield* failure("This engine cannot narrate the episode language.");
    const script = podcastScriptText(transcript);
    if (!script || script.length > MAX_PODCAST_SCRIPT_CHARACTERS)
      return yield* failure("The podcast script is empty or exceeds the narration limit.");
    const passages =
      staged || target.audio
        ? []
        : yield* Effect.try({
            try: () => splitPodcastPassages(script, narrator.dual),
            catch: (cause) =>
              failure(cause instanceof Error ? cause.message : "The podcast script is invalid."),
          });
    if (!staged && !target.audio && !passages.length)
      return yield* failure("The podcast script contains no spoken passages.");
    if (!mustAlreadyExist) yield* saveScript(root, scriptFile(stem), transcript);

    const state: PodcastJobState = staged
      ? {
          jobId: recording!.state.jobId,
          phase: "queued",
          completed: recording!.state.completed,
          total: recording!.state.total,
          audioStaged: true,
        }
      : { jobId: yield* random.uuidV4(), phase: "queued", completed: 0, total: passages.length };
    const job: Active = {
      record: {
        format: 1,
        ...(versionId ? { versionId } : {}),
        transcriptRevision,
        narrator,
        state,
        ...(staged ? { audioRevision: recording!.audioRevision! } : {}),
      },
    };
    yield* persist(cwd, stem, job.record);
    running.set(key, job);
    yield* emitJob(root, stem, versionId, state);
    // Superseded jobs' audio, and any a crash left before its record was replaced.
    yield* removeStages(cwd, stem, state.jobId);

    const release = () => {
      if (running.get(key) === job) running.delete(key);
    };
    /** Saves the next state, then shows it; nothing after a cancel. Returns whether it applied. */
    const transition = Effect.fn("PodcastJobs.transition")(
      function* (
        next: Partial<PodcastJobState> | ((state: PodcastJobState) => PodcastJobState),
        fields: Partial<Record> = {},
      ) {
        if (job.cancelled) return false;
        let state =
          typeof next === "function" ? next(job.record.state) : { ...job.record.state, ...next };
        if (state.phase === "failed" && job.record.audioRevision) {
          state = {
            ...state,
            audioStaged: (yield* stagedNames(cwd, stem)).includes(`${state.jobId}.mp3`),
          };
        }
        const record = { ...job.record, ...fields, state };
        // Even when storage is full, live views must see the failure before the job disappears.
        const save = persist(cwd, stem, record);
        if (state.phase === "failed")
          yield* save.pipe(Effect.catch((error) => Effect.logWarning(error)));
        else yield* save;
        job.record = record;
        // Whoever reacts to a finished job reads its record and may start the next one at once.
        if (record.state.phase === "ready" || record.state.phase === "failed") release();
        yield* emitJob(root, stem, versionId, record.state);
        return true;
      },
      Effect.uninterruptible,
      episodeLock(key),
    );
    // Live only: a restart reports the job interrupted whatever its progress.
    const progress = (completed: number) =>
      Effect.suspend(() => {
        if (job.cancelled) return Effect.void;
        job.record = { ...job.record, state: { ...job.record.state, completed } };
        return emitJob(root, stem, versionId, job.record.state);
      });
    const publish = Effect.fn("PodcastJobs.publish")(function* (encoded: Uint8Array) {
      // A recovered stage keeps the original bytes, even if the caller chose another narrator.
      const recording = staged ? undefined : podcastRecording(narrator);
      const audio = recording ? tagPodcastRecording(encoded, recording) : encoded;
      if (audio.byteLength > MAX_PODCAST_AUDIO_BYTES)
        return yield* failure("The podcast MP3 exceeds the audio size limit.");
      const revision = job.record.audioRevision ?? (yield* audioRevision(audio));
      // From here a cancel sees the job saving, until its final record is saved.
      if (!(yield* transition({ phase: "saving" }, { audioRevision: revision }))) return;
      if (!staged) yield* writeStage(cwd, stem, state.jobId, audio);
      yield* transition({ audioStaged: true });
      yield* saveWorkspacePodcast(files, {
        cwd,
        stem,
        transcript,
        audio,
        requireExistingTranscript: true,
      }).pipe(
        Effect.mapError((error) =>
          error.relativePath === scriptFile(stem) ? scriptMoved() : error,
        ),
      );
      yield* emitEpisodes(root);
      const { absolutePath } = yield* files
        .resolveEntryPath({ cwd, relativePath: audioFile(stem) })
        .pipe(Effect.mapError(() => failure("Could not check the saved podcast MP3.")));
      const published = yield* hashedIdentity(absolutePath);
      if (published?.revision !== revision)
        return yield* failure("The saved podcast MP3 changed while it was being published.");
      yield* requireSavedScript(cwd, stem, transcript);
      // Removed first: a crash before the record is saved still leaves a verifiable recording.
      yield* removeStages(cwd, stem);
      yield* transition((state) => readyState(state, stem), {
        audioIdentity: published.identity,
      });
    }, Effect.uninterruptible);

    const narrate = Effect.gen(function* () {
      if (narrator.provider === "desktop")
        return yield* failure("Desktop audio must be rendered by the client.");
      yield* transition({ phase: "narrating" });
      // Every passage is authorized; each account's use is logged once per job.
      const loggedAccounts = new Set<string>();
      return yield* media.encode((consume) =>
        Effect.forEach(
          passages,
          ({ text, speaker }, index) => {
            return narratePodcastPassage(
              providers,
              cloud,
              {
                projectId: root.projectId,
                engineId: narrator.engineId,
                provider: narrator.provider,
                language: narrator.language,
                text,
                ...podcastSpeakerRoute(narrator, speaker),
              },
              agent,
              { loggedAccounts },
            ).pipe(
              Effect.flatMap(({ audio }) => consume(audio)),
              Effect.andThen(progress(index + 1)),
            );
          },
          { discard: true },
        ),
      );
    }).pipe(engineLane(narrator.engineId));

    const rendered = staged ?? target.audio;
    const background = (rendered ? publish(rendered) : Effect.flatMap(narrate, publish)).pipe(
      Effect.catch((cause) =>
        transition({
          phase: "failed",
          message: isNarrationError(cause)
            ? cause.message
            : "Could not publish the matching script and MP3. Check for conflicting files and retry.",
          invalidScript: isPodcastScriptError(cause),
          ...(narrator.provider === "phonon" &&
          job.record.state.phase === "narrating" &&
          !job.record.audioRevision &&
          !isPodcastScriptError(cause)
            ? { canFallbackToKokoro: true as const }
            : {}),
        }).pipe(Effect.ignore),
      ),
      Effect.ensuring(Effect.sync(release)),
      Effect.interruptible,
    );
    job.fiber = yield* Effect.forkIn(background, scope);
    return state;
  });

  const startEpisode = Effect.fn("PodcastJobs.startEpisode")(function* (
    projectId: ProjectId,
    target: StartTarget,
    narratorFor: Effect.Effect<Record["narrator"] | undefined, PodcastNarrationError>,
    agent?: AccountSessionScope,
  ) {
    const root = yield* projectRoot(projectId);
    return yield* start(root, target, narratorFor, agent).pipe(
      Effect.uninterruptible,
      episodeLock(episodeKey(root.cwd, target.stem)),
    );
  });

  // One incomplete upload per episode. The episode lock serializes replacement, append and
  // handoff. An interrupted upload is superseded on retry or swept with other temporary files.
  const upload = Effect.fn("PodcastJobs.upload")(
    function* (
      root: Root,
      input: Extract<ProjectPodcastJobInput, { action: "upload-local" | "publish-upload" }>,
    ) {
      const { cwd } = root;
      const { stem, uploadId } = input;
      const directory = episodeDirectory(cwd, stem);
      const name = digest([root.projectId, input.versionId, uploadId].join("\0")) + ".upload";
      const file = path.join(directory, name);
      yield* afterSweep;
      if (input.action === "upload-local" && input.offset === 0) {
        for (const other of yield* stagedNames(cwd, stem))
          if (other.endsWith(".upload") && other !== name)
            yield* fs.remove(path.join(directory, other));
        yield* writePrivate(cwd, stem, name, input.chunk);
        return null;
      }
      const { size } = yield* fs.stat(file);
      if (input.action === "upload-local") {
        if (
          Number(size) !== input.offset ||
          input.offset + input.chunk.length > MAX_PODCAST_AUDIO_BYTES
        )
          return yield* failure("The podcast upload is out of sequence. Retry saving.");
        yield* fs.writeFile(file, input.chunk, { flag: "a" });
        return null;
      }
      if (Number(size) !== input.size)
        return yield* failure("The podcast upload is incomplete. Retry saving.");
      const audio = yield* fs.readFile(file);
      yield* fs.remove(file);
      return yield* start(
        root,
        { ...input, audio, requireSaved: true },
        Effect.succeed(input.narrator),
        undefined,
      );
    },
    Effect.mapError((cause) =>
      isNarrationError(cause) ? cause : failure("Could not transfer the recording. Retry saving."),
    ),
  );

  const execute = Effect.fn("PodcastJobs.execute")(function* (input: ProjectPodcastJobInput) {
    if (input.action === "upload-local" || input.action === "publish-upload") {
      const root = yield* projectRoot(input.projectId);
      return yield* upload(root, input).pipe(
        Effect.uninterruptible,
        episodeLock(episodeKey(root.cwd, input.stem)),
      );
    }
    if (input.action === "publish-local")
      return yield* startEpisode(
        input.projectId,
        { ...input, requireSaved: true },
        Effect.succeed(input.narrator),
      );
    if (input.action === "start")
      return yield* startEpisode(input.projectId, input, Effect.succeed(input.narrator));
    const root = yield* projectRoot(input.projectId);
    return input.action === "status" ? yield* status(root, input) : yield* cancel(root, input);
  });

  const subscribe = Effect.fn("PodcastJobs.subscribe")(function* ({
    projectId,
  }: ProjectSubscribePodcastJobsInput) {
    yield* projectRoot(projectId);
    // Opens with `episodes`, so a client reconciles what it missed while disconnected.
    const subscriber: Subscriber = {
      jobs: new Map(),
      episodes: true,
      pending: Latch.makeUnsafe(true),
    };
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        const set = subscribers.get(projectId) ?? new Set();
        set.add(subscriber);
        subscribers.set(projectId, set);
      }),
      () =>
        Effect.sync(() => {
          const set = subscribers.get(projectId);
          set?.delete(subscriber);
          if (set?.size === 0) subscribers.delete(projectId);
        }),
    );
    const next = Effect.gen(function* () {
      yield* subscriber.pending.await;
      subscriber.pending.closeUnsafe();
      const batch: PodcastJobEvent[] = subscriber.episodes ? [{ type: "episodes" }] : [];
      batch.push(...subscriber.jobs.values());
      subscriber.episodes = false;
      subscriber.jobs.clear();
      return batch;
    });
    return Stream.fromEffectRepeat(next).pipe(Stream.flattenIterable);
  });

  const readDocument = Effect.fn("PodcastJobs.readDocument")(function* (
    cwd: string,
    scriptPath: string,
  ) {
    if (!isPodcastRead({ scriptPath }))
      return yield* failure(
        "Choose a podcast Markdown file directly inside the project’s Podcasts folder.",
      );
    if ((yield* inspect(cwd, scriptPath)) === "absent")
      return yield* failure("This podcast script does not exist in the project.");
    const file = yield* files
      .readFile({ cwd, relativePath: scriptPath })
      .pipe(Effect.mapError(() => failure("Could not open the podcast script.")));
    const document = !file.truncated ? readPodcastDocument(file.contents) : undefined;
    if (!document) return yield* failure("This file is not a readable Scient podcast document.");
    return { document, file };
  });

  const describe = (scriptPath: string, revision: string, document: PodcastDocument) =>
    ({
      title: episodeTitle(stemFromScript(scriptPath)),
      scriptPath,
      revision,
      ...(document.episodeId ? { episodeId: document.episodeId } : {}),
      ...(document.scriptVersionId ? { scriptVersionId: document.scriptVersionId } : {}),
      script: document.script,
      focus: document.focus,
      language: document.settings.language,
      speakers: document.settings.hosts,
      ...(document.settings.phononVoice ? { phononVoice: document.settings.phononVoice } : {}),
      ...(document.settings.secondPhononVoice
        ? { secondPhononVoice: document.settings.secondPhononVoice }
        : {}),
      ...(document.settings.reverseVoices
        ? { reverseVoices: document.settings.reverseVoices }
        : {}),
      length: document.settings.length,
      sources: document.sources,
      library: document.library,
    }) satisfies typeof PodcastEpisode.Type;

  const read = Effect.fn("PodcastJobs.readEpisode")(function* (
    project: PodcastProject,
    { scriptPath }: typeof PodcastRead.Type,
  ) {
    const { cwd } = yield* projectRoot(project.projectId);
    const { document, file } = yield* readDocument(cwd, scriptPath);
    return describe(scriptPath, file.revision, document);
  });

  const saveVersion = Effect.fn("PodcastJobs.saveVersion")(function* (
    root: Root,
    title: string,
    document: PodcastDocument,
  ) {
    if (!document.script.trim() || document.script.length > MAX_PODCAST_SCRIPT_CHARACTERS)
      return yield* failure("The podcast script is empty or exceeds the narration limit.");
    const id = yield* random.uuidV4();
    const stem = podcastStemForTitle(title, id);
    const scriptPath = scriptFile(stem);
    const version = { ...document, episodeId: document.episodeId ?? id, scriptVersionId: id };
    const transcript = formatPodcastDocument(version);
    yield* saveScript(root, scriptPath, transcript, true);
    return describe(scriptPath, revisionForBytes(bytes(transcript)), version);
  });

  const create = Effect.fn("PodcastJobs.createEpisode")(function* (
    project: PodcastProject,
    input: typeof PodcastCreate.Type,
  ) {
    const root = yield* projectRoot(project.projectId);
    const { cwd } = root;
    const sources = [...new Set(input.sources ?? [])];
    for (const source of sources) {
      if (
        /^(?:[A-Za-z]:|[\\/])/u.test(source) ||
        source.split(/[\\/]/u).some((part) => part === "..") ||
        workspaceEntryDisposition(source).visibility !== "ordinary" ||
        (yield* inspect(cwd, source)) === "absent"
      )
        return yield* failure(
          "Podcast sources must be existing files inside the project. Use project-relative paths.",
        );
      const entry = yield* files
        .resolveEntryPath({ cwd, relativePath: source })
        .pipe(
          Effect.mapError(() => failure("Could not verify a podcast source inside this project.")),
        );
      const stat = yield* fs
        .stat(entry.absolutePath)
        .pipe(
          Effect.mapError(() => failure("Could not read a podcast source inside this project.")),
        );
      if (stat.type !== "File") return yield* failure("Select files as podcast sources.");
    }
    return yield* saveVersion(root, input.title, {
      settings: episodeSettings(input, defaultEpisode),
      focus: input.focus ?? "",
      script: input.script,
      sources,
      library: [],
    });
  });

  const edit = Effect.fn("PodcastJobs.editEpisode")(function* (
    project: PodcastProject,
    input: typeof PodcastEdit.Type,
  ) {
    const root = yield* projectRoot(project.projectId);
    const { document, file } = yield* readDocument(root.cwd, input.scriptPath);
    if (file.revision !== input.revision)
      return yield* failure(
        "The podcast script changed. Read it again before saving a new version.",
      );
    return yield* saveVersion(root, input.title ?? episodeTitle(stemFromScript(input.scriptPath)), {
      ...document,
      settings: episodeSettings(input, document.settings),
      focus: input.focus ?? document.focus,
      script: input.script,
    });
  });

  const list = Effect.fn("PodcastJobs.listEpisodes")(function* (
    project: PodcastProject,
    input: typeof PodcastList.Type,
  ) {
    const { cwd } = yield* projectRoot(project.projectId);
    if ((yield* inspect(cwd, "Podcasts")) === "absent") return { episodes: [] };
    const directory = yield* files
      .withSettledWorkspaceRead({ cwd }, () =>
        entries.listDirectory({ cwd, relativeDirectory: "Podcasts", view: "ordinary" }),
      )
      .pipe(Effect.mapError(() => failure("Could not list the project’s Podcasts folder.")));
    if (!directory.complete)
      return yield* failure("Could not list all files in the project’s Podcasts folder.");
    const pairs = pairPodcastFiles(
      directory.entries.filter((entry) => entry.kind === "file").map((entry) => entry.name),
    );
    const offset = input.offset ?? 0;
    const page = pairs.slice(offset, offset + (input.limit ?? 25));
    const listed = yield* Effect.forEach(
      page,
      Effect.fnUntraced(function* (pair) {
        const scriptPath = pair.script === undefined ? undefined : `Podcasts/${pair.script}`;
        const document =
          scriptPath !== undefined &&
          isPodcastRead({ scriptPath }) &&
          (yield* readDocument(cwd, scriptPath).pipe(Effect.orElseSucceed(() => null)));
        if (!document && pair.audio === undefined) return null;
        return {
          title: episodeTitle(pair.stem),
          ...(document ? { scriptPath } : {}),
          ...(pair.audio === undefined ? {} : { audioFile: `Podcasts/${pair.audio}` }),
        };
      }),
      { concurrency: 4 },
    );
    const next = offset + page.length;
    return {
      episodes: listed.filter((episode) => episode !== null),
      ...(next < pairs.length && page.length ? { nextOffset: next } : {}),
    };
  });

  /** The first Scient Agent signed in to Grok, as the podcast composer picks it. */
  const grokInstance = Effect.gen(function* () {
    for (const instance of yield* providers.listInstances) {
      if (!instance.enabled || !instance.narrateGrok) continue;
      if (canNarrateWithGrok(yield* instance.snapshot.getSnapshot)) return instance.instanceId;
    }
    return undefined;
  });

  const startSaved = Effect.fn("PodcastJobs.startSaved")(function* (
    project: PodcastProject,
    input: typeof PodcastStart.Type,
    actor: AccountSessionScope,
  ) {
    if (actor.projectId !== project.projectId)
      return yield* failure("The podcast project no longer matches the agent’s project.");
    const { cwd } = yield* projectRoot(project.projectId);
    const { document, file } = yield* readDocument(cwd, input.scriptPath);
    if (file.revision !== input.revision)
      return yield* failure("The podcast script changed. Read it again before narrating.");
    if (!document.scriptVersionId)
      return yield* failure(
        "Save a new script version before starting a background job for this older podcast.",
      );
    // Asked only when there is no matching staged audio to publish.
    const narratorFor = Effect.gen(function* () {
      const provider = input.provider ?? "phonon";
      const throughAgent = provider === "phonon" || provider === "grok";
      if (!throughAgent && !input.engineId)
        return yield* failure("Select a configured cloud engine to narrate this podcast.");
      const engineId =
        input.engineId ??
        (provider === "grok"
          ? yield* grokInstance
          : (yield* providers.listInstances).find(
              (instance) => instance.enabled && instance.narratePodcast,
            )?.instanceId);
      if (!engineId)
        return yield* failure(
          provider === "grok"
            ? "Grok narration needs Scient Agent 0.2.0 or later on this project environment, signed in to Grok. Sign in under Settings."
            : "Phonon is unavailable on this project environment. Connect a narrator in Settings.",
        );
      const { language, reverseVoices, hosts, phononVoice, secondPhononVoice } = document.settings;
      return {
        provider,
        engineId,
        language,
        dual: hosts === 2,
        ...(reverseVoices ? { reverseVoices } : {}),
        ...(phononVoice ? { phononVoice } : {}),
        ...(secondPhononVoice ? { secondPhononVoice } : {}),
      } satisfies PodcastNarrationEngine;
    });
    return yield* startEpisode(
      project.projectId,
      {
        stem: stemFromScript(input.scriptPath),
        versionId: document.scriptVersionId,
        transcript: file.contents,
        requireSaved: true,
      },
      narratorFor,
      { ...actor, unattended: true },
    );
  });

  const savedJob = Effect.fn("PodcastJobs.savedJob")(function* (
    project: PodcastProject,
    action: "status" | "cancel",
    { scriptPath }: typeof PodcastRead.Type,
  ) {
    const root = yield* projectRoot(project.projectId);
    const { document } = yield* readDocument(root.cwd, scriptPath);
    if (!document.scriptVersionId) return null;
    const target = { stem: stemFromScript(scriptPath), versionId: document.scriptVersionId };
    return action === "status" ? yield* status(root, target) : yield* cancel(root, target);
  });

  return PodcastJobs.of({
    execute,
    guardEpisodeMove,
    subscribe,
    create,
    edit,
    list,
    read,
    startSaved,
    savedJob,
  });
});

export const layer = Layer.effect(PodcastJobs, make);
