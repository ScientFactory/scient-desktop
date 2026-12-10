// @effect-diagnostics nodeBuiltinImport:off - FileSystem cannot create a FIFO, and reads spy on native realpath.
import * as NodeFSP from "node:fs/promises";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it, describe, expect } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as KnownWorkspaces from "./KnownWorkspaces.ts";
import * as WorkspaceEntries from "./WorkspaceEntries.ts";
import * as WorkspaceFileSystem from "./WorkspaceFileSystem.ts";
// SCIENT-FORK:START — exercise podcast publication with this suite's real workspace.
import { saveWorkspacePodcast } from "../scient/podcast/saveWorkspacePodcast.ts";
import { PodcastJobs, layer as podcastJobsLayer } from "../scient/podcast/PodcastJobs.ts";
import { PodcastMedia } from "../scient/podcast/PodcastMedia.ts";
import { ProjectStoreV2, type ProjectRow } from "../orchestration-v2/ProjectStore.ts";
import { ProviderInstanceRegistry } from "../provider/ProviderInstanceRegistry.ts";
import type { ScientProviderInstance } from "../provider/ScientProviderInstance.ts";
import { CloudEngines } from "../transcription/CloudEngines.ts";
import {
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type ProjectPodcastJobInput,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";
// SCIENT-FORK:END
import * as WorkspacePaths from "./WorkspacePaths.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import { vi } from "vite-plus/test";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFSP>();
  return { ...actual, realpath: vi.fn(actual.realpath), open: vi.fn(actual.open) };
});

const whitespaceFilePaths =
  HostProcess.Platform.defaultValue() === "win32"
    ? [" report.txt"]
    : [" report.txt", "report.txt ", "\treport.txt\t", " "];

const UNKNOWN_WORKSPACE_PREFIX = "t3code-unknown-workspace-";
const layerKnownWorkspacesTest = Layer.mock(KnownWorkspaces.KnownWorkspaces)({
  assertContains: (cwd) =>
    cwd.includes(UNKNOWN_WORKSPACE_PREFIX)
      ? Effect.fail(new KnownWorkspaces.UnknownWorkspaceError({ cwd }))
      : Effect.void,
});

const layerProject = WorkspaceFileSystem.layer.pipe(
  Layer.provide(layerKnownWorkspacesTest),
  Layer.provide(WorkspacePaths.layer),
  Layer.provide(WorkspaceEntries.layer.pipe(Layer.provide(WorkspacePaths.layer))),
);

const layerTest = Layer.empty.pipe(
  Layer.provideMerge(layerProject),
  Layer.provideMerge(WorkspaceEntries.layer.pipe(Layer.provide(WorkspacePaths.layer))),
  Layer.provideMerge(WorkspacePaths.layer),
  Layer.provideMerge(VcsDriverRegistry.layer.pipe(Layer.provide(VcsProcess.layer))),
  Layer.provideMerge(
    ServerConfig.ServerConfig.layerTest(process.cwd(), {
      prefix: "t3-workspace-files-test-",
    }),
  ),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const makeTempDir = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  return yield* fileSystem.makeTempDirectoryScoped({
    prefix: "t3code-workspace-files-",
  });
});

const writeTextFile = Effect.fn("writeTextFile")(function* (
  cwd: string,
  relativePath: string,
  contents = "",
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const absolutePath = path.join(cwd, relativePath);
  yield* fileSystem
    .makeDirectory(path.dirname(absolutePath), { recursive: true })
    .pipe(Effect.orDie);
  yield* fileSystem.writeFileString(absolutePath, contents).pipe(Effect.orDie);
});

it.layer(layerTest, { excludeTestServices: true })("WorkspaceFileSystemLive", (it) => {
  // SCIENT-FORK:START — retry a podcast save after losing its success response.
  const podcastJobFixture = Effect.fn("podcastJobFixture")(function* (
    instances: ReadonlyArray<ScientProviderInstance> = [],
    audio = new TextEncoder().encode("synthetic test MP3"),
  ) {
    const cwd = yield* makeTempDir;
    const files = yield* WorkspaceFileSystem.WorkspaceFileSystem;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const entered = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const failed = yield* Deferred.make<void>();
    const ready = yield* Deferred.make<void>();
    const projectId = ProjectId.make("test-podcast-project");
    const command = {
      action: "start",
      cwd,
      projectId,
      stem: "test-podcast",
      transcript: "---\npodcast: 1\n---\n\n# Script\n\nScript for this recording.",
      narrator: { provider: "openai", engineId: "test", language: "en", dual: false },
    } satisfies ProjectPodcastJobInput;
    const passages: Array<Parameters<NonNullable<CloudEngines["Service"]["narrate"]>>[0]> = [];
    const agents: Array<Parameters<NonNullable<CloudEngines["Service"]["narrate"]>>[1]> = [];
    const jobLayer = podcastJobsLayer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(ProjectStoreV2)({
            get: (id) =>
              Effect.succeed(
                id === projectId
                  ? Option.some({ projectId, workspaceRoot: cwd } as ProjectRow)
                  : Option.none(),
              ),
          }),
          Layer.mock(ProviderInstanceRegistry)({
            listInstances: Effect.succeed(instances),
            getInstance: (id) =>
              Effect.succeed(instances.find((instance) => instance.instanceId === id)),
          }),
          Layer.mock(CloudEngines)({
            narrate: (input, agent) =>
              Effect.gen(function* () {
                passages.push(input);
                agents.push(agent);
                yield* Deferred.succeed(entered, undefined);
                yield* Deferred.await(release);
                return { audio };
              }),
          }),
          Layer.succeed(PodcastMedia, {
            encode: (source) => source(() => Effect.void).pipe(Effect.as(audio)),
          }),
          Layer.succeed(WorkspaceFileSystem.WorkspaceFileSystem, {
            ...files,
            writeBinaryFile: (input) =>
              files.writeBinaryFile(input).pipe(
                Effect.tap(() => {
                  const record = new TextDecoder().decode(input.bytes);
                  return record.includes('"phase":"ready"')
                    ? Deferred.succeed(ready, undefined)
                    : record.includes('"phase":"failed"')
                      ? Deferred.succeed(failed, undefined)
                      : Effect.void;
                }),
              ),
          }),
        ),
      ),
    );
    const open = Effect.fn("openPodcastJobService")(function* () {
      const scope = yield* Scope.fork(yield* Scope.Scope);
      const context = yield* Layer.buildWithScope(jobLayer, scope);
      return { jobs: Context.get(context, PodcastJobs), close: Scope.close(scope, Exit.void) };
    });
    return {
      open,
      entered,
      release,
      failed,
      ready,
      command,
      files,
      transcriptPath: path.join(cwd, "Podcasts", "test-podcast.md"),
      audioPath: path.join(cwd, "Podcasts", "test-podcast.mp3"),
      fs,
      audio,
      calls: () => passages.length,
      passages,
      agents,
    };
  });

  it.effect("shares one job, observes a server restart and retries from its saved script", () =>
    Effect.gen(function* () {
      const test = yield* podcastJobFixture();
      const first = yield* test.open();
      const start = yield* first.jobs.execute(test.command);
      yield* Deferred.await(test.entered);
      const duplicate = yield* first.jobs.execute(test.command);
      expect(duplicate).toMatchObject({ jobId: start?.jobId, phase: "narrating" });
      const changed = yield* first.jobs
        .execute({
          ...test.command,
          transcript: test.command.transcript + " Changed after the first start.",
        })
        .pipe(Effect.flip);
      expect(changed.message).toMatch(/different revision/iu);
      expect(test.calls()).toBe(1);
      expect(yield* test.fs.readFileString(test.transcriptPath)).toBe(test.command.transcript);
      yield* first.close;
      const restarted = yield* test.open();
      expect(yield* restarted.jobs.execute({ ...test.command, action: "status" })).toMatchObject({
        phase: "interrupted",
        jobId: start?.jobId,
      });
      const retry = yield* restarted.jobs.execute(test.command);
      expect(retry?.jobId).not.toBe(start?.jobId);
      yield* Deferred.succeed(test.release, undefined);
      yield* Deferred.await(test.ready);
      expect(yield* restarted.jobs.execute({ ...test.command, action: "status" })).toMatchObject({
        phase: "ready",
        jobId: retry?.jobId,
      });
      expect(Uint8Array.from(yield* test.fs.readFile(test.audioPath))).toEqual(test.audio);
      yield* restarted.close;
      const observer = yield* test.open();
      expect(yield* observer.jobs.execute({ ...test.command, action: "status" })).toMatchObject({
        phase: "ready",
        jobId: retry?.jobId,
      });
      expect(yield* observer.jobs.execute({ ...test.command, action: "cancel" })).toMatchObject({
        phase: "ready",
        jobId: retry?.jobId,
      });
      yield* test.fs.remove(test.transcriptPath);
      expect(yield* observer.jobs.execute({ ...test.command, action: "retry-save" })).toMatchObject(
        {
          phase: "ready",
          jobId: retry?.jobId,
        },
      );
      expect(yield* test.fs.readFileString(test.transcriptPath)).toBe(test.command.transcript);
      expect(test.calls()).toBe(2);
      yield* test.fs.writeFileString(test.audioPath, "unrelated audio");
      expect(yield* observer.jobs.execute({ ...test.command, action: "status" })).toMatchObject({
        phase: "interrupted",
        jobId: retry?.jobId,
      });
    }),
  );

  it.effect("removes the staged copy of a full-length recording once it is saved", () =>
    Effect.gen(function* () {
      // Larger than the 1 MiB the workspace delete accepts.
      const path = yield* Path.Path;
      const test = yield* podcastJobFixture([], new Uint8Array(2 * 1024 * 1024).fill(7));
      const jobs = yield* test.open();
      yield* jobs.jobs.execute(test.command);
      yield* Deferred.succeed(test.release, undefined);
      yield* Deferred.await(test.ready);
      // Saving finishes before the job's scope closes.
      yield* jobs.close;
      expect(Uint8Array.from(yield* test.fs.readFile(test.audioPath))).toEqual(test.audio);
      const records = path.join(path.dirname(path.dirname(test.audioPath)), ".scient", "podcasts");
      expect(
        (yield* test.fs.readDirectory(records)).filter((name) => name.endsWith(".mp3")),
      ).toEqual([]);
    }),
  );

  it.effect("keeps the staged audio after a save conflict and retries the same pair", () =>
    Effect.gen(function* () {
      const test = yield* podcastJobFixture();
      const first = yield* test.open();
      const start = yield* first.jobs.execute(test.command);
      yield* Deferred.await(test.entered);
      yield* test.fs.writeFileString(test.audioPath, "preexisting MP3 bytes");
      yield* Deferred.succeed(test.release, undefined);
      yield* Deferred.await(test.failed);
      expect(yield* test.fs.readFileString(test.audioPath)).toBe("preexisting MP3 bytes");
      expect(yield* test.fs.readFileString(test.transcriptPath)).toBe(test.command.transcript);
      yield* first.close;
      const second = yield* test.open();
      yield* test.fs.remove(test.audioPath);
      const retry = yield* second.jobs.execute({ ...test.command, action: "retry-save" });
      expect(retry?.jobId).toBe(start?.jobId);
      yield* Deferred.await(test.ready);
      expect(test.calls()).toBe(1);
      expect(Uint8Array.from(yield* test.fs.readFile(test.audioPath))).toEqual(test.audio);
    }),
  );

  it.effect("creates, lists and revises the panel’s podcast files and shares their jobs", () =>
    Effect.gen(function* () {
      const test = yield* podcastJobFixture();
      const first = yield* test.open();
      const { jobs } = first;
      const { cwd, projectId } = test.command;
      const project = { cwd, projectId };
      yield* writeTextFile(cwd, "notes.md", "Synthetic source");
      const episode = yield* jobs.create(project, {
        title: "Soil moisture",
        script: "The first episode.",
        sources: ["notes.md"],
      });
      expect(episode.episodeId).toBe(episode.scriptVersionId);
      expect(yield* jobs.list(project, {})).toEqual({
        episodes: [{ title: "Soil moisture", scriptPath: episode.scriptPath }],
      });
      expect(yield* jobs.read(project, episode)).toEqual(episode);
      const input = {
        ...episode,
        provider: "openai",
        engineId: "test",
      } as const;
      const actor = {
        threadId: ThreadId.make("podcast-agent"),
        projectId,
        unattended: false,
        scheduledTaskId: "podcast-task",
      };
      const started = yield* jobs.startSaved(project, input, actor);
      yield* Deferred.await(test.entered);
      const stem = episode.scriptPath.slice("Podcasts/".length, -3);
      const panelTarget = { ...project, stem, versionId: episode.scriptVersionId! };
      expect(yield* jobs.execute({ ...panelTarget, action: "status" })).toMatchObject({
        jobId: started?.jobId,
        phase: "narrating",
      });
      expect(test.agents).toEqual([{ ...actor, unattended: true }]);
      yield* first.close;
      const second = yield* test.open();
      expect(yield* second.jobs.execute({ ...panelTarget, action: "status" })).toMatchObject({
        jobId: started?.jobId,
        phase: "interrupted",
      });
      expect(
        yield* second.jobs
          .startSaved(project, { ...episode, retrySave: true }, actor)
          .pipe(Effect.flip),
      ).toMatchObject({
        detail: "The staged MP3 is missing or belongs to a different script.",
      });
      expect(test.calls()).toBe(1);
      const retry = yield* second.jobs.startSaved(project, input, actor);
      expect(retry?.jobId).not.toBe(started?.jobId);
      const path = yield* Path.Path;
      const audioPath = path.join(cwd, "Podcasts", `${stem}.mp3`);
      yield* test.fs.writeFileString(audioPath, "unrelated recording");
      yield* Deferred.succeed(test.release, undefined);
      yield* Deferred.await(test.failed);
      expect(test.agents).toEqual([
        { ...actor, unattended: true },
        { ...actor, unattended: true },
      ]);
      yield* second.close;
      yield* test.fs.remove(audioPath);
      const third = yield* test.open();
      const transcript = yield* test.fs.readFileString(path.join(cwd, episode.scriptPath));
      const recovered = yield* third.jobs.execute({
        ...panelTarget,
        action: "retry-save",
        transcript,
      });
      expect(recovered?.jobId).toBe(retry?.jobId);
      yield* Deferred.await(test.ready);
      expect(test.calls()).toBe(2);
      const edited = yield* third.jobs.edit(project, {
        scriptPath: episode.scriptPath,
        revision: episode.revision,
        script: "The revised script.",
      });
      expect(edited.episodeId).toBe(episode.episodeId);
      expect(edited.scriptVersionId).not.toBe(episode.scriptVersionId);
      expect(yield* third.jobs.read(project, episode)).toEqual(episode);
      expect(yield* third.jobs.savedJob(project, "status", edited)).toBeNull();
      expect(yield* third.jobs.savedJob(project, "status", episode)).toMatchObject({
        phase: "ready",
        audioPath: `Podcasts/${stem}.mp3`,
      });
      expect(
        yield* third.jobs
          .edit(project, {
            ...episode,
            revision: edited.revision,
            script: "A stale edit.",
          })
          .pipe(Effect.flip),
      ).toBeInstanceOf(Error);
      expect(
        yield* third.jobs.read({ ...project, cwd: cwd + "-other" }, episode).pipe(Effect.flip),
      ).toBeInstanceOf(Error);
      expect(
        yield* third.jobs.read(project, { scriptPath: "Podcasts/../notes.md" }).pipe(Effect.flip),
      ).toBeInstanceOf(Error);
    }),
  );

  it.effect("starts an agent's Grok podcast on the Scient Agent signed in to Grok", () =>
    Effect.gen(function* () {
      const spoken: string[] = [];
      const agent = (id: string, signedIn: boolean) =>
        ({
          instanceId: ProviderInstanceId.make(id),
          enabled: true,
          snapshot: {
            getSnapshot: Effect.succeed({
              enabled: true,
              driver: "scient",
              installed: true,
              version: "0.2.0",
              connection: { accounts: [{ id: "xai-oauth", connected: signedIn }] },
            }),
          },
          narrateGrok: (text: string, speaker: "first" | "second") =>
            Effect.sync(() => {
              spoken.push(`${id}:${speaker}:${text}`);
              return new TextEncoder().encode("synthetic Grok MP3");
            }),
        }) as unknown as ScientProviderInstance;
      const actor = {
        threadId: ThreadId.make("podcast-agent"),
        projectId: ProjectId.make("test-podcast-project"),
        unattended: false,
        scheduledTaskId: "podcast-task",
      };
      const signedOutOnly = yield* podcastJobFixture([agent("signed-out", false)]);
      const lone = yield* signedOutOnly.open();
      const loneProject = {
        cwd: signedOutOnly.command.cwd,
        projectId: signedOutOnly.command.projectId,
      };
      const unsigned = yield* lone.jobs.create(loneProject, { title: "Rivers", script: "Hello." });
      expect(
        yield* lone.jobs
          .startSaved(loneProject, { ...unsigned, provider: "grok" }, actor)
          .pipe(Effect.flip),
      ).toMatchObject({
        detail:
          "Grok narration needs Scient Agent 0.2.0 or later on this project environment, signed in to Grok. Sign in under Settings.",
      });
      yield* lone.close;

      const test = yield* podcastJobFixture([agent("signed-out", false), agent("grok", true)]);
      const { jobs, close } = yield* test.open();
      const project = { cwd: test.command.cwd, projectId: test.command.projectId };
      const episode = yield* jobs.create(project, { title: "Soil", script: "Welcome." });
      yield* jobs.startSaved(project, { ...episode, provider: "grok" }, actor);
      yield* Deferred.await(test.ready);
      expect(spoken).toEqual(["grok:first:Welcome."]);
      expect(test.calls()).toBe(0);
      yield* close;
    }),
  );

  it.effect("saves the Hebrew script and routes both passages with swapped cloud voices", () =>
    Effect.gen(function* () {
      const test = yield* podcastJobFixture();
      const { jobs } = yield* test.open();
      const first = "מדדנו 12 דגימות.";
      const second = "נכון, והשווינו את התוצאות.";
      const transcript = `---\npodcast: 1\nlanguage: "he"\n---\n\n# Script\n\nHost 1: ${first}\nHost 2: ${second}`;
      const narrator = {
        ...test.command.narrator,
        language: "he",
        dual: true,
        reverseVoices: true,
      } as const;
      const command = { ...test.command, transcript, narrator };
      expect(
        yield* jobs
          .execute({ ...command, narrator: { ...narrator, provider: "xai" } })
          .pipe(Effect.flip),
      ).toMatchObject({
        detail: "This engine cannot narrate the episode language.",
      });
      expect(test.passages).toEqual([]);
      const started = yield* jobs.execute(command);
      yield* Deferred.await(test.entered);
      yield* Deferred.succeed(test.release, undefined);
      yield* Deferred.await(test.ready);
      const { projectId, stem, cwd } = command;
      expect(yield* jobs.execute({ projectId, stem, cwd, action: "status" })).toMatchObject({
        jobId: started?.jobId,
        phase: "ready",
        completed: 2,
      });
      const binding = { projectId, engineId: "test", provider: "openai", language: "he" };
      expect(test.passages).toEqual([
        { ...binding, text: first, speaker: "second" },
        { ...binding, text: second, speaker: "first" },
      ]);
      expect(yield* test.fs.readFileString(test.transcriptPath)).toBe(transcript);
    }),
  );

  it.effect(
    "cancels narration and keeps its script and stopped state across a server restart",
    () =>
      Effect.gen(function* () {
        const test = yield* podcastJobFixture();
        const first = yield* test.open();
        yield* first.jobs.execute(test.command);
        yield* Deferred.await(test.entered);
        expect(yield* first.jobs.execute({ ...test.command, action: "cancel" })).toMatchObject({
          phase: "stopped",
        });
        expect(yield* test.fs.exists(test.audioPath)).toBe(false);
        yield* first.close;
        const second = yield* test.open();
        expect(yield* second.jobs.execute({ ...test.command, action: "status" })).toMatchObject({
          phase: "stopped",
        });
        expect(yield* test.fs.readFileString(test.transcriptPath)).toBe(test.command.transcript);
      }),
  );
  it.effect("saves and reopens a podcast with an hour-sized payload and long Markdown", () =>
    Effect.gen(function* () {
      const files = yield* WorkspaceFileSystem.WorkspaceFileSystem;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = yield* makeTempDir;
      const transcript =
        '---\npodcast: 1\nlength: "60"\n---\n# Script\n\n' + "Words. ".repeat(10_000);
      const audio = new Uint8Array((96_000 / 8) * 60 * 60);
      const saved = yield* saveWorkspacePodcast(files, {
        cwd,
        stem: "hour-long",
        transcript,
        audio,
      });
      expect(Number((yield* fs.stat(path.join(cwd, saved.audioPath))).size)).toBe(audio.byteLength);
      const reopened = yield* files.readFile({ cwd, relativePath: saved.transcriptPath });
      expect(reopened.truncated).toBe(false);
      expect(reopened.contents).toBe(transcript);
    }),
  );
  it.effect("replays a podcast save without replacing either file", () =>
    Effect.gen(function* () {
      const files = yield* WorkspaceFileSystem.WorkspaceFileSystem;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = yield* makeTempDir;
      const input = {
        cwd,
        stem: "episode",
        transcript: "Episode script",
        audio: Uint8Array.of(1, 2, 3),
      };
      const saved = yield* saveWorkspacePodcast(files, input);
      expect(yield* saveWorkspacePodcast(files, input)).toEqual(saved);
      expect(
        yield* Effect.isFailure(
          saveWorkspacePodcast(files, { ...input, transcript: "Other script" }),
        ),
      ).toBe(true);
      expect(yield* fs.readFileString(path.join(cwd, "Podcasts", "episode.md"))).toBe(
        input.transcript,
      );
      expect(Array.from(yield* fs.readFile(path.join(cwd, "Podcasts", "episode.mp3")))).toEqual([
        1, 2, 3,
      ]);
    }),
  );
  it.effect("repairs a podcast with either saved file missing", () =>
    Effect.gen(function* () {
      const files = yield* WorkspaceFileSystem.WorkspaceFileSystem;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = yield* makeTempDir;
      const transcript = "Episode script";
      const audio = Uint8Array.of(1, 2, 3);
      const transcriptOnly = { cwd, stem: "transcript-only", transcript, audio };
      const audioOnly = { ...transcriptOnly, stem: "audio-only" };
      yield* writeTextFile(cwd, "Podcasts/transcript-only.md", transcript);
      yield* fs.writeFile(path.join(cwd, "Podcasts", "audio-only.mp3"), audio);

      for (const input of [transcriptOnly, audioOnly]) {
        const saved = yield* saveWorkspacePodcast(files, input);
        expect(yield* fs.readFileString(path.join(cwd, saved.transcriptPath))).toBe(transcript);
        expect(Array.from(yield* fs.readFile(path.join(cwd, saved.audioPath)))).toEqual([1, 2, 3]);
        expect(yield* saveWorkspacePodcast(files, input)).toEqual(saved);
      }
      expect((yield* fs.readDirectory(path.join(cwd, "Podcasts"))).sort()).toEqual([
        "audio-only.md",
        "audio-only.mp3",
        "transcript-only.md",
        "transcript-only.mp3",
      ]);
    }),
  );
  it.effect("leaves a conflicting partial podcast alone", () =>
    Effect.gen(function* () {
      const files = yield* WorkspaceFileSystem.WorkspaceFileSystem;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = yield* makeTempDir;
      const transcriptOnly = {
        cwd,
        stem: "script-conflict",
        transcript: "New text",
        audio: Uint8Array.of(1, 2, 3),
      };
      const audioOnly = { ...transcriptOnly, stem: "audio-conflict" };
      const originalAudio = Uint8Array.of(4, 5, 6);
      yield* writeTextFile(cwd, "Podcasts/script-conflict.md", "Old text");
      yield* fs.writeFile(path.join(cwd, "Podcasts", "audio-conflict.mp3"), originalAudio);

      for (const input of [transcriptOnly, audioOnly]) {
        const result = yield* Effect.result(saveWorkspacePodcast(files, input));
        expect(result).toMatchObject({ _tag: "Failure", failure: { failure: "path_exists" } });
      }
      expect(yield* fs.readFileString(path.join(cwd, "Podcasts", "script-conflict.md"))).toBe(
        "Old text",
      );
      expect(
        Array.from(yield* fs.readFile(path.join(cwd, "Podcasts", "audio-conflict.mp3"))),
      ).toEqual([4, 5, 6]);
      expect(yield* fs.exists(path.join(cwd, "Podcasts", "script-conflict.mp3"))).toBe(false);
      expect(yield* fs.exists(path.join(cwd, "Podcasts", "audio-conflict.md"))).toBe(false);
    }),
  );
  // SCIENT-FORK:END
  describe("getMetadata", () => {
    it.effect(
      "reports actual kinds for extensionless files, dotfiles, and dotted directories",
      () =>
        Effect.gen(function* () {
          const service = yield* WorkspaceFileSystem.WorkspaceFileSystem;
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const cwd = yield* makeTempDir;
          yield* writeTextFile(cwd, "custom-name", "hello");
          yield* writeTextFile(cwd, ".npmrc", "registry=test");
          yield* fs.makeDirectory(path.join(cwd, "folder.ts"));
          const file = path.join(cwd, "custom-name");
          const result = yield* service.getMetadata({
            paths: [
              file,
              path.join(cwd, ".npmrc"),
              path.join(cwd, "folder.ts"),
              file,
              path.join(cwd, "missing"),
              "relative-path",
            ],
          });
          expect(result.entries).toEqual([
            { kind: "file", byteLength: 5 },
            { kind: "file", byteLength: 13 },
            { kind: "directory" },
            { kind: "file", byteLength: 5 },
            null,
            null,
          ]);
        }),
    );

    // A file chip for `file://attacker.test/s/a.ts` in an agent's message sent
    // the Windows user's NTLM credentials to attacker.test as it rendered.
    it.effect("never stats a network path", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const statted: Array<string> = [];
        const service = yield* WorkspaceFileSystem.make.pipe(
          Effect.provideService(
            FileSystem.FileSystem,
            FileSystem.FileSystem.of({
              ...fs,
              stat: (requestedPath) => {
                statted.push(requestedPath);
                return fs.stat(requestedPath);
              },
            }),
          ),
          Effect.provide(layerKnownWorkspacesTest),
        );
        const paths = [
          "\\\\attacker.test\\s\\a.ts",
          "//attacker.test/s/a.ts",
          "/\\attacker.test\\s",
        ];
        expect((yield* service.getMetadata({ paths })).entries).toEqual([null, null, null]);
        expect(statted).toEqual([]);
      }),
    );
  });

  describe("readFile", () => {
    it.effect("reads UTF-8 files relative to the workspace root", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const cwd = yield* makeTempDir;
        yield* writeTextFile(cwd, "src/index.ts", "export const answer = 42;\n");

        const result = yield* workspaceFileSystem.readFile({
          cwd,
          relativePath: "src/index.ts",
        });

        expect(result).toEqual({
          relativePath: "src/index.ts",
          contents: "export const answer = 42;\n",
          // SCIENT-FORK: Scient reads carry a revision for revision-checked saves.
          revision: expect.stringMatching(/^sha256:[0-9a-f]{64}$/u),
          byteLength: 26,
          truncated: false,
        });

        const bomContents = "\uFEFFexport const answer = 42;\n";
        yield* writeTextFile(cwd, "bom.ts", bomContents);
        const bomRead = yield* workspaceFileSystem.readFile({ cwd, relativePath: "bom.ts" });
        yield* workspaceFileSystem.writeFile({
          cwd,
          relativePath: "bom.ts",
          contents: bomRead.contents.replace("42", "43"),
        });
        const fs = yield* FileSystem.FileSystem;
        const saved = yield* fs.readFile(`${cwd}/bom.ts`);
        expect([...saved]).toEqual([...new TextEncoder().encode(bomContents.replace("42", "43"))]);

        yield* writeTextFile(cwd, "report.txt", "ordinary file");
        for (const relativePath of whitespaceFilePaths) {
          yield* writeTextFile(cwd, relativePath, "whitespace file");
          const read = yield* workspaceFileSystem.readFile({ cwd, relativePath });
          expect(read.contents).toBe("whitespace file");
          expect(read.relativePath).toBe(relativePath);
        }
      }),
    );

    it.effect("reads host files outside the workspace root by absolute path", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        const outsideDir = yield* makeTempDir;
        yield* writeTextFile(outsideDir, "cleanup-report.md", "# Report\n");
        const absolutePath = path.join(outsideDir, "cleanup-report.md");

        const result = yield* workspaceFileSystem.readFile({
          cwd,
          relativePath: absolutePath,
        });

        expect(result).toEqual({
          relativePath: absolutePath,
          contents: "# Report\n",
          byteLength: 9,
          truncated: false,
          // SCIENT-FORK:START — Scient reads outside files read-only, with a revision.
          revision: expect.stringMatching(/^sha256:[0-9a-f]{64}$/u),
          readOnly: true,
          outsideWorkspace: true,
          // SCIENT-FORK:END
        });

        for (const relativePath of whitespaceFilePaths) {
          yield* writeTextFile(outsideDir, relativePath, "whitespace file");
          const requestedPath = path.join(outsideDir, relativePath);
          const read = yield* workspaceFileSystem.readFile({ cwd, relativePath: requestedPath });
          expect(read.contents).toBe("whitespace file");
          expect(read.relativePath).toBe(requestedPath);
        }
      }),
    );

    it.effect.each(["~/.claude/CLAUDE.md"])(
      "reads %s from the server home outside the workspace",
      (relativePath) =>
        Effect.gen(function* () {
          const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
          const cwd = yield* makeTempDir;
          const home = yield* makeTempDir;
          yield* writeTextFile(home, ".claude/CLAUDE.md", "# Notes\n");
          yield* writeTextFile(cwd, "~/.claude/CLAUDE.md", "Workspace decoy\n");

          const result = yield* workspaceFileSystem
            .readFile({ cwd, relativePath })
            .pipe(Effect.provideService(HostProcess.HomeDirectory, home));

          expect(result).toEqual({
            relativePath,
            contents: "# Notes\n",
            byteLength: 8,
            truncated: false,
            // SCIENT-FORK:START — Scient reads outside files read-only, with a revision.
            revision: expect.stringMatching(/^sha256:/),
            readOnly: true,
            outsideWorkspace: true,
            // SCIENT-FORK:END
          });
        }),
    );

    it.effect("does not read server state files", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const config = yield* ServerConfig.ServerConfig;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        yield* writeTextFile(config.secretsDir, "example.bin", "example\n");
        yield* writeTextFile(config.stateDir, "statev2.sqlite", "example\n");

        for (const input of [
          { cwd, relativePath: path.join(config.secretsDir, "example.bin") },
          { cwd: config.stateDir, relativePath: "statev2.sqlite" },
        ]) {
          const error = yield* workspaceFileSystem.readFile(input).pipe(Effect.flip);
          expect(error).toBeInstanceOf(WorkspacePaths.WorkspacePathOutsideRootError);
        }
        const metadata = yield* workspaceFileSystem.getMetadata({
          paths: [
            path.join(config.secretsDir, "example.bin"),
            path.join(config.stateDir, "statev2.sqlite"),
            config.stateDir,
          ],
        });
        expect(metadata.entries).toEqual([null, null, { kind: "directory" }]);
      }),
    );

    // Agents on Windows copy paths from Git Bash, which prints `C:\x` as `/c/x`.
    it.effect.runIf(HostProcess.Platform.defaultValue() === "win32")(
      "reads a Git Bash drive path on Windows",
      () =>
        Effect.gen(function* () {
          const service = yield* WorkspaceFileSystem.WorkspaceFileSystem;
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const cwd = yield* makeTempDir;
          const filePath = path.join(yield* fs.realPath(yield* makeTempDir), "notes.md");
          yield* fs.writeFileString(filePath, "# Notes\n");
          const gitBashPath = `/${filePath[0]!.toLowerCase()}${filePath.slice(2).replaceAll("\\", "/")}`;

          expect((yield* service.getMetadata({ paths: [gitBashPath] })).entries).toEqual([
            { kind: "file", byteLength: 8 },
          ]);
          const result = yield* service.readFile({ cwd, relativePath: gitBashPath });
          expect(result).toMatchObject({ contents: "# Notes\n", truncated: false });
        }),
    );

    it.effect("refuses a network path outside the workspace", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;

        const error = yield* workspaceFileSystem
          .readFile({ cwd: "//nas.test/share/project", relativePath: "//attacker.test/s/a.md" })
          .pipe(Effect.flip);

        expect(error).toBeInstanceOf(WorkspacePaths.WorkspacePathOutsideRootError);
      }),
    );

    // SCIENT-FORK: "reads the network path it checked" runs in WorkspaceFileSystem.scient.test.ts,
    // which stubs Scient's read settlement so the Win32 probe never touches the share.

    it.effect.skipIf(!symlinksSupported)(
      "reads through symlinks that resolve outside the workspace root as read-only",
      () =>
        Effect.gen(function* () {
          const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const cwd = yield* makeTempDir;
          const outsideDir = yield* makeTempDir;
          yield* writeTextFile(outsideDir, "specs/design.md", "outside\n");
          yield* writeTextFile(cwd, "inside.md", "inside\n");
          yield* fileSystem.symlink(outsideDir, path.join(cwd, "_files"));

          // SCIENT-FORK: Scient's readFile refuses a path that leaves the root; viewFile reads it.
          const result = yield* workspaceFileSystem.viewFile({
            cwd,
            relativePath: "_files/specs/design.md",
          });
          expect(result).toMatchObject({
            relativePath: "_files/specs/design.md",
            contents: "outside\n",
            readOnly: true,
          });

          const inside = yield* workspaceFileSystem.readFile({ cwd, relativePath: "inside.md" });
          expect(inside.readOnly).toBeUndefined();

          // SCIENT-FORK: Scient's readFile refuses a path that leaves the root; viewFile reads it.
          const missing = yield* workspaceFileSystem.viewFile({
            cwd,
            relativePath: "_files/missing/t3.json",
            allowMissing: true,
          });
          expect(missing.exists).toBe(false);
        }),
    );

    it.effect("drops a multibyte character split by the read limit", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        const limit = 1024 * 1024;
        const euro = new TextEncoder().encode("€");
        const bytes = new Uint8Array(limit - 1 + euro.length).fill(0x61);
        bytes.set(euro, limit - 1);
        yield* fileSystem.writeFile(path.join(cwd, "large.txt"), bytes);

        const result = yield* workspaceFileSystem.readFile({ cwd, relativePath: "large.txt" });

        expect(result.truncated).toBe(true);
        expect(result.byteLength).toBe(bytes.length);
        expect(result.contents).toBe("a".repeat(limit - 1));
      }),
    );

    it.effect.each([
      { name: "a NUL byte", bytes: [0x61, 0, 0x62] },
      { name: "invalid UTF-8", bytes: [0x63, 0x61, 0x66, 0xe9] },
    ])("rejects files with $name without leaking their contents", ({ bytes }) =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        const absolutePath = path.join(cwd, "asset.bin");
        yield* fileSystem.writeFile(absolutePath, Uint8Array.from(bytes));

        const error = yield* workspaceFileSystem
          .readFile({ cwd, relativePath: "asset.bin" })
          .pipe(Effect.flip);
        const resolvedPath = yield* fileSystem.realPath(absolutePath);

        expect(error).toBeInstanceOf(WorkspaceFileSystem.WorkspaceBinaryFileError);
        expect(error).toMatchObject({
          workspaceRoot: cwd,
          relativePath: "asset.bin",
          resolvedPath,
        });
        expect("cause" in error).toBe(false);
        expect("contents" in error).toBe(false);
      }),
    );
  });

  describe("writeFile", () => {
    it.effect("rejects writes outside a known workspace", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fileSystem = yield* FileSystem.FileSystem;
        const cwd = yield* fileSystem.makeTempDirectoryScoped({
          prefix: UNKNOWN_WORKSPACE_PREFIX,
        });

        const error = yield* workspaceFileSystem
          .writeFile({ cwd, relativePath: "plan.md", contents: "# nope\n" })
          .pipe(Effect.flip);

        expect(error).toBeInstanceOf(KnownWorkspaces.UnknownWorkspaceError);
        expect(yield* fileSystem.readDirectory(cwd)).toEqual([]);
      }),
    );

    it.effect("rejects writes by absolute path", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        const outsideDir = yield* makeTempDir;
        const absolutePath = path.join(outsideDir, "cleanup-report.md");

        const error = yield* workspaceFileSystem
          .writeFile({ cwd, relativePath: absolutePath, contents: "# Edited\n" })
          .pipe(Effect.flip);

        expect(error).toBeInstanceOf(WorkspacePaths.WorkspacePathOutsideRootError);
      }),
    );

    it.effect("saves over an existing file without rescanning the workspace", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        yield* writeTextFile(cwd, "src/main.ts", "export {};\n");

        yield* workspaceFileSystem.writeFile({
          cwd,
          relativePath: "src/main.ts",
          contents: "export const edited = true;\n",
        });

        expect(yield* fileSystem.readFileString(path.join(cwd, "src/main.ts"))).toBe(
          "export const edited = true;\n",
        );

        yield* writeTextFile(cwd, "report.txt", "ordinary file");
        for (const relativePath of whitespaceFilePaths) {
          yield* writeTextFile(cwd, relativePath, "whitespace file");
          const written = yield* workspaceFileSystem.writeFile({
            cwd,
            relativePath,
            contents: "edited",
          });
          expect(yield* fileSystem.readFileString(path.join(cwd, "report.txt"))).toBe(
            "ordinary file",
          );
          expect(yield* fileSystem.readFileString(path.join(cwd, relativePath))).toBe("edited");
          expect(written.relativePath).toBe(relativePath);
        }
      }).pipe(
        Effect.provide(
          Layer.fresh(WorkspaceFileSystem.layer).pipe(
            Layer.provide(layerKnownWorkspacesTest),
            Layer.provide(WorkspacePaths.layer),
            Layer.provide(
              Layer.mock(WorkspaceEntries.WorkspaceEntries)({
                refresh: () => Effect.die("An overwrite rescanned the workspace."),
              }),
            ),
          ),
        ),
      ),
    );

    it.effect("rejects writes outside the workspace root", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const cwd = yield* makeTempDir;
        const path = yield* Path.Path;
        const fileSystem = yield* FileSystem.FileSystem;

        for (const relativePath of ["../escape.md", "../escape.md ", " folder/../../escape.md"]) {
          const error = yield* workspaceFileSystem
            .writeFile({ cwd, relativePath, contents: "# nope\n" })
            .pipe(Effect.flip);

          expect(error).toBeInstanceOf(WorkspacePaths.WorkspacePathOutsideRootError);
        }

        const escapedPath = path.resolve(cwd, "..", "escape.md");
        const escapedStat = yield* fileSystem
          .stat(escapedPath)
          .pipe(Effect.orElseSucceed(() => null));
        expect(escapedStat).toBeNull();
      }),
    );

    it.effect.skipIf(!symlinksSupported)(
      "rejects writes through symlinks that resolve outside the workspace root",
      () =>
        Effect.gen(function* () {
          const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const cwd = yield* makeTempDir;
          const outsideDir = yield* makeTempDir;
          yield* writeTextFile(outsideDir, "existing.md", "outside\n");
          yield* fileSystem.symlink(outsideDir, path.join(cwd, "linked-dir"));
          yield* fileSystem.symlink(
            path.join(outsideDir, "existing.md"),
            path.join(cwd, "linked-file.md"),
          );
          yield* fileSystem.symlink(
            path.join(outsideDir, "missing.md"),
            path.join(cwd, "dangling.md"),
          );

          for (const relativePath of [
            "linked-dir/new.md",
            "linked-dir/nested/new.md",
            "linked-file.md",
          ]) {
            const error = yield* workspaceFileSystem
              .writeFile({ cwd, relativePath, contents: "# nope\n" })
              .pipe(Effect.flip);
            expect(error).toBeInstanceOf(WorkspaceFileSystem.WorkspaceFilePathEscapeError);
          }
          const danglingError = yield* workspaceFileSystem
            .writeFile({ cwd, relativePath: "dangling.md", contents: "# nope\n" })
            .pipe(Effect.flip);
          expect(danglingError).toBeInstanceOf(
            WorkspaceFileSystem.WorkspaceFileSystemOperationError,
          );
          expect(danglingError).toMatchObject({ operation: "realpath-target" });

          expect((yield* fileSystem.readDirectory(outsideDir)).toSorted()).toEqual(["existing.md"]);
          expect(yield* fileSystem.readFileString(path.join(outsideDir, "existing.md"))).toBe(
            "outside\n",
          );
        }),
    );

    it.effect.skipIf(!symlinksSupported)(
      "writes through symlinks that stay inside the workspace root",
      () =>
        Effect.gen(function* () {
          const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const parentDir = yield* makeTempDir;
          const cwd = path.join(parentDir, "workspace");
          const cwdAlias = path.join(parentDir, "workspace-alias");
          yield* writeTextFile(cwd, "docs/README.md", "old\n");
          yield* fileSystem.symlink(path.join(cwd, "docs"), path.join(cwd, "docs-alias"));
          yield* fileSystem.symlink("docs/README.md", path.join(cwd, "README.md"));
          yield* fileSystem.symlink(cwd, cwdAlias);

          yield* workspaceFileSystem.writeFile({
            cwd,
            relativePath: "docs-alias/plans/plan.md",
            contents: "# Plan\n",
          });
          yield* workspaceFileSystem.writeFile({
            cwd,
            relativePath: "README.md",
            contents: "new\n",
          });
          yield* workspaceFileSystem.writeFile({
            cwd: cwdAlias,
            relativePath: "notes.md",
            contents: "notes\n",
          });
          // `..` after a link in cwd is resolved by name, as for the relative path.
          yield* fileSystem.symlink(path.join(cwd, "docs/plans"), path.join(cwd, "plans-alias"));
          yield* workspaceFileSystem.writeFile({
            cwd: `${path.join(cwd, "plans-alias")}${path.sep}..`,
            relativePath: "dotdot.md",
            contents: "dotdot\n",
          });

          expect(yield* fileSystem.readFileString(path.join(cwd, "docs/plans/plan.md"))).toBe(
            "# Plan\n",
          );
          expect(yield* fileSystem.readFileString(path.join(cwd, "docs/README.md"))).toBe("new\n");
          expect(yield* fileSystem.readLink(path.join(cwd, "README.md"))).toBe("docs/README.md");
          expect(yield* fileSystem.readFileString(path.join(cwd, "notes.md"))).toBe("notes\n");
          expect(yield* fileSystem.readFileString(path.join(cwd, "dotdot.md"))).toBe("dotdot\n");
        }),
    );

    it.effect("refuses writes into git's own folders", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        yield* writeTextFile(cwd, ".git/config", "[core]\n");
        yield* writeTextFile(cwd, ".bare/HEAD", "ref: refs/heads/main\n");
        yield* writeTextFile(cwd, ".bare/objects/info/packs");
        yield* writeTextFile(cwd, ".bare/refs/heads/main");
        yield* writeTextFile(cwd, ".bare/hooks/pre-push.sample");
        // Only a linked worktree's `.git` file ends the upward check, not any `.git` folder.
        yield* fileSystem.makeDirectory(path.join(cwd, ".bare/hooks/.git"));
        yield* writeTextFile(cwd, ".bare/worktrees/main/HEAD", "ref: refs/heads/main\n");
        yield* writeTextFile(cwd, ".bare/worktrees/main/commondir", "../..\n");
        if (symlinksSupported) yield* fileSystem.symlink(".git", path.join(cwd, "docs"));

        for (const [folder, relativePath] of [
          [cwd, ".git/config"],
          [cwd, ".git/hooks/pre-commit"],
          [cwd, "sub/.git"],
          [cwd, ".GIT/config"],
          [cwd, ".gıt/config"],
          [cwd, ".git. /config"],
          [cwd, ".git::$INDEX_ALLOCATION/config"],
          [cwd, "GIT~1/config"],
          [path.join(cwd, ".git"), "config"],
          [cwd, ".bare/config"],
          [path.join(cwd, ".bare"), "hooks/post-checkout"],
          [path.join(cwd, ".bare/hooks"), "post-checkout"],
          [path.join(cwd, ".bare/worktrees/main"), "commondir"],
          ...(symlinksSupported ? [[cwd, "docs/config"] as const] : []),
        ] as const) {
          const error = yield* workspaceFileSystem
            .writeFile({ cwd: folder, relativePath, contents: "[core]\n\tfsmonitor = x\n" })
            .pipe(Effect.flip);
          expect(error).toBeInstanceOf(WorkspaceFileSystem.WorkspaceFilePathEscapeError);
        }

        expect(yield* fileSystem.readFileString(path.join(cwd, ".git/config"))).toBe("[core]\n");
        expect(yield* fileSystem.exists(path.join(cwd, ".bare/config"))).toBe(false);
        expect((yield* fileSystem.readDirectory(path.join(cwd, ".bare/hooks"))).toSorted()).toEqual(
          [".git", "pre-push.sample"],
        );
        expect(yield* fileSystem.exists(path.join(cwd, "sub"))).toBe(false);
        expect(
          yield* fileSystem.readFileString(path.join(cwd, ".bare/worktrees/main/commondir")),
        ).toBe("../..\n");
      }),
    );

    it.effect("writes files that sit beside git's folders", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const parentDir = yield* makeTempDir;
        const bare = path.join(parentDir, "repo.git");
        yield* writeTextFile(bare, "HEAD", "ref: refs/heads/main\n");
        yield* writeTextFile(bare, "objects/info/packs");
        yield* writeTextFile(bare, "refs/heads/main");
        yield* writeTextFile(bare, "main/.git", `gitdir: ${path.join(bare, "worktrees/main")}\n`);

        for (const [cwd, relativePath] of [
          [path.join(bare, "main"), ".gitignore"],
          [path.join(bare, "main"), ".gitattributes"],
          [path.join(bare, "main"), ".github/workflows/ci.yml"],
          [path.join(bare, "main"), "vendor/lib.git/README.md"],
          [path.join(bare, "main/.github"), "CODEOWNERS"],
          [bare, "main/plan.md"],
        ] as const) {
          yield* workspaceFileSystem.writeFile({ cwd, relativePath, contents: "ok\n" });
          expect(yield* fileSystem.readFileString(path.join(cwd, relativePath))).toBe("ok\n");
        }
      }),
    );
  });
});
