import {
  MAX_PODCAST_AUDIO_BYTES,
  MAX_PODCAST_SCRIPT_CHARACTERS,
  MAX_PODCAST_TRANSCRIPT_CHARACTERS,
  PodcastJobState,
  PodcastNarrationEngine,
  PodcastNarrationError,
  supportsPodcastLanguage,
  type ProjectPodcastJobInput,
} from "@t3tools/contracts";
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
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Semaphore from "effect/Semaphore";
import { ProjectStoreV2 } from "../../orchestration-v2/ProjectStore.ts";
import { ProviderInstanceRegistry } from "../../provider/ProviderInstanceRegistry.ts";
import { CloudEngines } from "../../transcription/CloudEngines.ts";
import { WorkspaceFileSystem } from "../../workspace/WorkspaceFileSystem.ts";
import { WorkspaceEntries } from "../../workspace/WorkspaceEntries.ts";
import type { AccountSessionScope } from "../accounts/AccountsService.ts";
import { workspaceEntryDisposition } from "../workspace/WorkspaceEntryPolicy.ts";
import { revisionForBytes } from "../workspace/WorkspaceFileMutations.ts";
import { narratePodcastPassage } from "./narratePodcastPassage.ts";
import { PodcastMedia } from "./PodcastMedia.ts";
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

const JobRecord = Schema.fromJsonString(
  Schema.Struct({
    format: Schema.Literal(1),
    scriptRevision: Schema.String,
    transcriptRevision: Schema.String,
    audioRevision: Schema.optionalKey(Schema.String),
    narrator: PodcastNarrationEngine,
    model: Schema.String,
    voices: Schema.Array(Schema.String),
    speakers: Schema.Array(Schema.Literals(["first", "second"])),
    state: PodcastJobState,
  }),
);
type Record = typeof JobRecord.Type;
const decodeRecord = Schema.decodeUnknownEffect(JobRecord);
const encodeRecord = Schema.encodeEffect(JobRecord);
const bytes = (text: string) => new TextEncoder().encode(text);
const failure = (detail: string) => new PodcastNarrationError({ detail });
const isNarrationError = Schema.is(PodcastNarrationError);
const records = ".scient/podcasts/";
const stateFile = (target: Pick<ProjectPodcastJobInput, "stem" | "versionId">) =>
  records +
  revisionForBytes(bytes(target.versionId ?? target.stem)).slice("sha256:".length) +
  ".json";
const stageFile = (jobId: string) => records + jobId + ".mp3";
const audioFile = (stem: string) => `Podcasts/${stem}.mp3`;
const scriptFile = (stem: string) => `Podcasts/${stem}.md`;
const stemFromScript = (path: string) => path.slice("Podcasts/".length, -3);
const episodeTitle = (stem: string) => stem.replace(/__[a-f0-9]{8}$/u, "");
const isPodcastRead = Schema.is(PodcastRead);

function episodeSettings(
  input: typeof PodcastCreate.Type | typeof PodcastEdit.Type,
  previous: EpisodeSettings,
): EpisodeSettings {
  return {
    ...previous,
    language: input.language ?? previous.language,
    length: input.targetMinutes === undefined ? previous.length : `${input.targetMinutes}`,
    secondVoice:
      input.speakers === 1
        ? undefined
        : input.speakers === 2
          ? (previous.secondVoice ?? (previous.voice === "am_adam" ? "af_heart" : "am_adam"))
          : previous.secondVoice,
    ...(input.phononVoice ? { phononVoice: input.phononVoice } : {}),
    ...(input.secondPhononVoice ? { secondPhononVoice: input.secondPhononVoice } : {}),
  };
}

function engineDetails(narrator: PodcastNarrationEngine) {
  const { model, voices } = {
    phonon: { model: "Phonon", voices: ["maeve", "trevor"] },
    grok: { model: "Grok TTS", voices: ["eve", "rex"] },
    openai: { model: "gpt-realtime-2.1-mini", voices: ["marin", "cedar"] },
    xai: { model: "xAI TTS", voices: ["eve", "rex"] },
    openrouter: {
      model: "mistralai/voxtral-mini-tts-2603",
      voices: ["en_paul_neutral", "gb_jane_neutral"],
    },
  }[narrator.provider];
  if (narrator.reverseVoices) voices.reverse();
  if (narrator.provider === "phonon") {
    if (narrator.phononVoice) voices[0] = narrator.phononVoice;
    if (narrator.secondPhononVoice) voices[1] = narrator.secondPhononVoice;
  }
  return { model, voices: narrator.dual ? voices : voices.slice(0, 1) };
}

export class PodcastJobs extends Context.Service<
  PodcastJobs,
  {
    readonly execute: (
      input: ProjectPodcastJobInput,
    ) => Effect.Effect<PodcastJobState | null, PodcastNarrationError>;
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
  const providers = yield* ProviderInstanceRegistry;
  const cloud = yield* CloudEngines;
  const media = yield* PodcastMedia;
  const random = yield* SecureRandom.SecureRandom;
  const scope = yield* Scope.Scope;
  const admission = Semaphore.makeUnsafe(1);
  const queue = Semaphore.makeUnsafe(1);
  type Active = { record: Record; fiber?: Fiber.Fiber<void, never>; cancelled?: true };
  const running = new Map<string, Active>();

  const projectRoot = Effect.fn("PodcastJobs.projectRoot")(function* (target: PodcastProject) {
    const project = yield* projects
      .get(target.projectId)
      .pipe(Effect.mapError(() => failure("Could not find the podcast project.")));
    if (project._tag === "None") return yield* failure("The podcast project is unavailable.");
    const cwd = project.value.workspaceRoot;
    if (
      target.cwd !== cwd &&
      target.cwd !== (yield* fs.realPath(cwd).pipe(Effect.orElseSucceed(() => undefined)))
    )
      return yield* failure("Podcast operations require the project’s main workspace.");
    return cwd;
  });

  const readRecord = Effect.fn("PodcastJobs.read")(
    function* (cwd: string, relativePath: string) {
      const found = yield* files.readFile({ cwd, relativePath, allowMissing: true });
      if (found.exists === false) return null;
      return yield* decodeRecord(found.contents);
    },
    Effect.mapError(() => failure("Could not read this episode’s narration record.")),
  );

  const persist = Effect.fn("PodcastJobs.persist")(
    function* (cwd: string, relativePath: string, record: Record) {
      const data = yield* encodeRecord(record);
      yield* files.writeBinaryFile({
        cwd,
        relativePath,
        bytes: bytes(data),
        rejectSymlinks: true,
      });
    },
    Effect.mapError(() => failure("Could not save this episode’s narration record.")),
  );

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

  const readAudio = Effect.fn("PodcastJobs.readAudio")(
    function* (cwd: string, relativePath: string) {
      if ((yield* inspect(cwd, relativePath)) === "absent") return null;
      const { absolutePath } = yield* files.resolveEntryPath({ cwd, relativePath });
      const stat = yield* fs.stat(absolutePath);
      if (
        stat.type !== "File" ||
        Number(stat.size) === 0 ||
        Number(stat.size) > MAX_PODCAST_AUDIO_BYTES
      )
        return yield* failure(`The existing ${relativePath} is not a supported podcast MP3.`);
      const result = yield* Effect.gen(function* () {
        const file = yield* fs.open(absolutePath, { flag: "r" });
        return yield* file.readAlloc(Number(stat.size) + 1);
      }).pipe(Effect.scoped);
      if (
        result._tag === "None" ||
        result.value.byteLength !== Number(stat.size) ||
        (yield* inspect(cwd, relativePath, result.value)) !== "matching"
      )
        return yield* failure(`The project file ${relativePath} changed while it was being read.`);
      return result.value;
    },
    (effect, _, relativePath) =>
      Effect.mapError(effect, (cause) =>
        isNarrationError(cause) ? cause : failure(`Could not read ${relativePath} in the project.`),
      ),
  );

  const savedPair = Effect.fn("PodcastJobs.savedPair")(
    function* (cwd: string, stem: string, record: Record) {
      if (!record.audioRevision) return false;
      const transcript = yield* files.readFile({
        cwd,
        relativePath: scriptFile(stem),
        allowMissing: true,
      });
      if (transcript.revision !== record.transcriptRevision || transcript.truncated) return false;
      const audio = yield* readAudio(cwd, audioFile(stem));
      return audio !== null && revisionForBytes(audio) === record.audioRevision;
    },
    Effect.mapError((cause) =>
      isNarrationError(cause) ? cause : failure("Could not check the saved podcast transcript."),
    ),
  );

  const saveScript = Effect.fn("PodcastJobs.saveScript")(function* (
    cwd: string,
    relativePath: string,
    transcript: string,
    createOnly = false,
  ) {
    if (transcript.length > MAX_PODCAST_TRANSCRIPT_CHARACTERS)
      return yield* failure("The script and its metadata exceed the podcast file limit.");
    const contents = bytes(transcript);
    const match = yield* inspect(cwd, relativePath, contents);
    if (match === "matching" && !createOnly) return;
    if (match !== "absent")
      return yield* failure(
        "A script already exists at this episode’s path. Reopen it or save as a new version.",
      );
    yield* files
      .createBinaryFile({ cwd, relativePath, bytes: contents, rejectSymlinks: true })
      .pipe(Effect.mapError(() => failure("Could not save the script in the project.")));
  });

  const execute = Effect.fn("PodcastJobs.execute")(
    function* (input: ProjectPodcastJobInput, agent?: AccountSessionScope) {
      const cwd = yield* projectRoot(input);
      const relativePath = stateFile(input);
      const key = cwd + "\0" + relativePath;
      const active = running.get(key);
      if (active) {
        if (
          (input.action === "start" || input.action === "retry-save") &&
          revisionForBytes(bytes(input.transcript)) !== active.record.transcriptRevision
        )
          return yield* failure(
            "An active narration job is using a different revision of this script.",
          );
        if (input.action !== "cancel" || active.record.state.phase === "saving")
          return active.record.state;
        active.cancelled = true;
        if (active.fiber) yield* Fiber.interrupt(active.fiber);
        const state = { ...active.record.state, phase: "stopped" as const };
        yield* persist(cwd, relativePath, { ...active.record, state });
        return state;
      }
      const previous = yield* readRecord(cwd, relativePath);
      if (input.action === "status" || input.action === "cancel") {
        if (!previous) return null;
        if (yield* savedPair(cwd, input.stem, previous))
          return { ...previous.state, phase: "ready" as const, audioPath: audioFile(input.stem) };
        const { audioPath: _, ...state } = previous.state;
        if (state.phase === "failed" || state.phase === "stopped") return state;
        return {
          ...state,
          phase: "interrupted" as const,
          ...(previous.audioRevision && (yield* inspect(cwd, stageFile(state.jobId))) !== "absent"
            ? { audioStaged: true }
            : {}),
          message:
            state.phase === "ready"
              ? "The saved MP3 and script no longer match this recording."
              : "Narration was interrupted. Retry from the saved script.",
        };
      }

      const { transcript, stem } = input;
      const narrator = input.action === "start" ? input.narrator : previous?.narrator;
      if (!narrator) return yield* failure("There is no staged recording for this episode.");
      if (!supportsPodcastLanguage(narrator.provider, narrator.language))
        return yield* failure("This engine cannot narrate the episode language.");
      const script = podcastScriptText(transcript);
      if (!script || script.length > MAX_PODCAST_SCRIPT_CHARACTERS)
        return yield* failure("The podcast script is empty or exceeds the narration limit.");
      const scriptRevision = revisionForBytes(bytes(script));
      const transcriptRevision = revisionForBytes(bytes(transcript));
      if (
        previous?.transcriptRevision === transcriptRevision &&
        (yield* savedPair(cwd, stem, previous))
      ) {
        return { ...previous.state, phase: "ready" as const, audioPath: audioFile(stem) };
      }
      const existingAudio = (yield* inspect(cwd, audioFile(stem))) !== "absent";
      if (existingAudio) {
        const stored =
          previous?.transcriptRevision === transcriptRevision && previous.audioRevision
            ? yield* readAudio(cwd, audioFile(stem))
            : null;
        if (!stored || revisionForBytes(stored) !== previous?.audioRevision)
          return yield* failure(
            "An MP3 already exists at this episode’s path. Move it aside or save the changed script as a new version.",
          );
      }
      const reusable =
        !existingAudio &&
        previous?.transcriptRevision === transcriptRevision &&
        previous.audioRevision
          ? yield* readAudio(cwd, stageFile(previous.state.jobId))
          : null;
      if (reusable && revisionForBytes(reusable) !== previous?.audioRevision)
        return yield* failure(
          "The staged podcast audio changed. The project files were preserved.",
        );
      // Recovery only publishes saved bytes. Any synthesis needs a new start with a live caller.
      if (input.action === "retry-save" && !existingAudio && !reusable)
        return yield* failure("The staged MP3 is missing or belongs to a different script.");
      yield* saveScript(cwd, scriptFile(stem), transcript);
      if (existingAudio && previous) {
        if (!(yield* savedPair(cwd, stem, previous)))
          return yield* failure(
            "The podcast files changed while the missing script was being restored.",
          );
        const state = { ...previous.state, phase: "ready" as const, audioPath: audioFile(stem) };
        yield* persist(cwd, relativePath, { ...previous, state });
        return state;
      }

      const passages = yield* Effect.try({
        try: () => splitPodcastPassages(script, narrator.dual),
        catch: (cause) =>
          failure(cause instanceof Error ? cause.message : "The podcast script is invalid."),
      });
      if (!passages.length)
        return yield* failure("The podcast script contains no spoken passages.");
      const state = {
        jobId: reusable ? previous!.state.jobId : yield* random.uuidV4(),
        phase: "queued" as const,
        completed: reusable ? previous!.state.completed : 0,
        total: reusable ? previous!.state.total : passages.length,
        ...(reusable ? { audioStaged: true } : {}),
      };
      const recordingEngine = reusable ? previous!.narrator : narrator;
      const job: Active = {
        record: {
          format: 1,
          scriptRevision,
          transcriptRevision,
          narrator: recordingEngine,
          ...engineDetails(recordingEngine),
          state,
          speakers: reusable ? previous!.speakers : passages.map(({ speaker }) => speaker),
          ...(reusable && previous?.audioRevision ? { audioRevision: previous.audioRevision } : {}),
        },
      };
      yield* persist(cwd, relativePath, job.record);
      running.set(key, job);

      const setState = Effect.fn("PodcastJobs.setState")(function* (
        next: Partial<PodcastJobState>,
      ) {
        job.record = { ...job.record, state: { ...job.record.state, ...next } };
        yield* persist(cwd, relativePath, job.record);
      });
      const publish = Effect.fn("PodcastJobs.publish")(function* (audio: Uint8Array) {
        if (job.cancelled) return;
        job.record = { ...job.record, audioRevision: revisionForBytes(audio) };
        yield* setState({ phase: "saving" });
        if (!reusable)
          yield* files.createBinaryFile({
            cwd,
            relativePath: stageFile(state.jobId),
            bytes: audio,
            rejectSymlinks: true,
          });
        yield* setState({ audioStaged: true });
        if ((yield* inspect(cwd, scriptFile(stem), bytes(transcript))) !== "matching")
          return yield* failure(
            "The saved podcast script changed or moved during narration. Open the matching script to retry the save.",
          );
        const saved = yield* saveWorkspacePodcast(files, { cwd, stem, transcript, audio });
        yield* setState({ phase: "ready", audioPath: saved.audioPath, audioStaged: false });
        // The workspace delete stops at 1 MiB, so remove Scient's own staged copy here, and only
        // while it still holds the audio just saved.
        yield* Effect.gen(function* () {
          const stage = stageFile(state.jobId);
          if ((yield* inspect(cwd, stage, audio)) !== "matching") return;
          const { absolutePath } = yield* files.resolveEntryPath({ cwd, relativePath: stage });
          yield* fs.remove(absolutePath);
        }).pipe(Effect.ignore);
      }, Effect.uninterruptible);

      const background = Effect.gen(function* () {
        if (reusable) return yield* publish(reusable);
        yield* setState({ phase: "narrating" });
        const audio = yield* media.encode((consume) =>
          Effect.forEach(
            passages,
            ({ text, speaker }, index) => {
              const mapped = narrator.reverseVoices
                ? speaker === "first"
                  ? "second"
                  : "first"
                : speaker;
              const voice = speaker === "first" ? narrator.phononVoice : narrator.secondPhononVoice;
              return narratePodcastPassage(
                providers,
                cloud,
                {
                  projectId: input.projectId,
                  engineId: narrator.engineId,
                  provider: narrator.provider,
                  language: narrator.language,
                  text,
                  speaker: mapped,
                  ...(voice ? { phononVoice: voice } : {}),
                },
                agent,
              ).pipe(
                Effect.flatMap(({ audio }) => consume(audio)),
                Effect.andThen(setState({ completed: index + 1 })),
              );
            },
            { discard: true },
          ),
        );
        yield* publish(audio);
      }).pipe(
        queue.withPermit,
        Effect.catch((cause) =>
          setState({
            phase: "failed",
            message: isNarrationError(cause)
              ? cause.message
              : "Could not publish the matching script and MP3. Check for conflicting files and retry.",
            invalidScript: isPodcastScriptError(cause),
          }).pipe(
            Effect.tapError((error) => Effect.logWarning(error)),
            Effect.ignore,
          ),
        ),
        Effect.ensuring(Effect.sync(() => running.delete(key))),
        Effect.interruptible,
      );
      job.fiber = yield* Effect.forkIn(background, scope);
      return job.record.state;
    },
    admission.withPermit,
    Effect.uninterruptible,
  );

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
      speakers: document.settings.secondVoice ? 2 : 1,
      voice: document.settings.voice,
      ...(document.settings.secondVoice ? { secondVoice: document.settings.secondVoice } : {}),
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
    const cwd = yield* projectRoot(project);
    const { document, file } = yield* readDocument(cwd, scriptPath);
    return describe(scriptPath, file.revision, document);
  });

  const saveVersion = Effect.fn("PodcastJobs.saveVersion")(function* (
    cwd: string,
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
    yield* saveScript(cwd, scriptPath, transcript, true);
    return describe(scriptPath, revisionForBytes(bytes(transcript)), version);
  });

  const create = Effect.fn("PodcastJobs.createEpisode")(function* (
    project: PodcastProject,
    input: typeof PodcastCreate.Type,
  ) {
    const cwd = yield* projectRoot(project);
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
    return yield* saveVersion(cwd, input.title, {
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
    const cwd = yield* projectRoot(project);
    const { document, file } = yield* readDocument(cwd, input.scriptPath);
    if (file.revision !== input.revision)
      return yield* failure(
        "The podcast script changed. Read it again before saving a new version.",
      );
    return yield* saveVersion(cwd, input.title ?? episodeTitle(stemFromScript(input.scriptPath)), {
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
    const cwd = yield* projectRoot(project);
    if ((yield* inspect(cwd, "Podcasts")) === "absent") return { episodes: [] };
    const directory = yield* files
      .withSettledWorkspaceRead({ cwd }, () =>
        entries.listDirectory({ cwd, relativeDirectory: "Podcasts", view: "ordinary" }),
      )
      .pipe(Effect.mapError(() => failure("Could not list the project’s Podcasts folder.")));
    if (!directory.complete)
      return yield* failure("Could not list all files in the project’s Podcasts folder.");
    const filesByName = new Set(
      directory.entries.filter((entry) => entry.kind === "file").map((entry) => entry.name),
    );
    const candidates = [
      ...new Set(
        [...filesByName]
          .filter((name) => /\.(?:md|mp3)$/u.test(name))
          .map((name) => name.slice(0, name.lastIndexOf("."))),
      ),
    ].sort();
    const offset = input.offset ?? 0;
    const page = candidates.slice(offset, offset + (input.limit ?? 25));
    const episodes: Array<(typeof PodcastListResult.Type.episodes)[number]> = [];
    for (const stem of page) {
      const scriptPath = scriptFile(stem);
      const document =
        filesByName.has(`${stem}.md`) &&
        isPodcastRead({ scriptPath }) &&
        (yield* readDocument(cwd, scriptPath).pipe(Effect.orElseSucceed(() => null)));
      const audioFile = filesByName.has(`${stem}.mp3`) ? `Podcasts/${stem}.mp3` : undefined;
      if (!document && !audioFile) continue;
      episodes.push({
        title: episodeTitle(stem),
        ...(document ? { scriptPath } : {}),
        ...(audioFile ? { audioFile } : {}),
      });
    }
    const next = offset + page.length;
    return { episodes, ...(next < candidates.length && page.length ? { nextOffset: next } : {}) };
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
    const cwd = yield* projectRoot(project);
    const { document, file } = yield* readDocument(cwd, input.scriptPath);
    if (file.revision !== input.revision)
      return yield* failure("The podcast script changed. Read it again before narrating.");
    if (!document.scriptVersionId)
      return yield* failure(
        "Save a new script version before starting a background job for this older podcast.",
      );
    const target = {
      ...project,
      cwd,
      stem: stemFromScript(input.scriptPath),
      versionId: document.scriptVersionId,
    };
    if (input.retrySave) {
      if (input.provider || input.engineId)
        return yield* failure("Retry saving uses the staged recording’s original narrator.");
      return yield* execute({ ...target, action: "retry-save", transcript: file.contents });
    }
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
    const { language, reverseVoices, secondVoice, phononVoice, secondPhononVoice } =
      document.settings;
    return yield* execute(
      {
        ...target,
        action: "start",
        transcript: file.contents,
        narrator: {
          provider,
          engineId,
          language,
          dual: Boolean(secondVoice),
          ...(reverseVoices ? { reverseVoices } : {}),
          ...(phononVoice ? { phononVoice } : {}),
          ...(secondPhononVoice ? { secondPhononVoice } : {}),
        },
      },
      { ...actor, unattended: true },
    );
  });

  const savedJob = Effect.fn("PodcastJobs.savedJob")(function* (
    project: PodcastProject,
    action: "status" | "cancel",
    { scriptPath }: typeof PodcastRead.Type,
  ) {
    const cwd = yield* projectRoot(project);
    const { document } = yield* readDocument(cwd, scriptPath);
    if (!document.scriptVersionId) return null;
    return yield* execute({
      ...project,
      cwd,
      action,
      stem: stemFromScript(scriptPath),
      versionId: document.scriptVersionId,
    });
  });

  return PodcastJobs.of({
    execute: Effect.fn("PodcastJobs.executePanel")((input: ProjectPodcastJobInput) =>
      execute(input),
    ),
    create,
    edit,
    list,
    read,
    startSaved,
    savedJob,
  });
});

export const layer = Layer.effect(PodcastJobs, make);
