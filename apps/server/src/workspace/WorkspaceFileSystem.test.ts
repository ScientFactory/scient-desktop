import * as Exit from "effect/Exit";
// @effect-diagnostics nodeBuiltinImport:off - FileSystem cannot create a FIFO, and reads spy on native realpath.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";

import * as NodePath from "@effect/platform-node/NodePath";
import * as NodePlatformCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { PROJECT_MISSING_FILE_REVISION } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { it, describe, expect } from "@effect/vitest";
import { vi } from "vite-plus/test";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as Tracer from "effect/Tracer";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import { makeFakeWslHost } from "../testUtils/fakeWsl.ts";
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
import * as Scope from "effect/Scope";
// SCIENT-FORK:END
import * as WorkspacePaths from "./WorkspacePaths.ts";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import { filePublicationTestHelper } from "../scient/workspace/fileExchange.testkit.ts";
import * as WorkspaceFileMutations from "../scient/workspace/WorkspaceFileMutations.ts";
import {
  awaitNativeReport,
  awaitWatchHint,
  syncNativeWatch,
  within,
  type NativeWatchReports,
} from "../scient/workspace/nativeFileWatch.testkit.ts";
const publicationHelper = await filePublicationTestHelper();

const watchReceipts = vi.hoisted(() => ({
  afterStart: undefined as (() => void) | undefined,
  reports: new Map() as NativeWatchReports,
  callbackFilename: undefined as string | Buffer | null | undefined,
  afterOffer: undefined as
    | ((value: unknown, filename: string | Buffer | null | undefined) => void)
    | undefined,
}));

vi.mock("effect/Queue", async (importOriginal) => {
  const original = await importOriginal<typeof import("effect/Queue")>();
  return {
    ...original,
    offerUnsafe: (...args: Parameters<typeof original.offerUnsafe>) => {
      const result = original.offerUnsafe(...args);
      watchReceipts.afterOffer?.(args[1], watchReceipts.callbackFilename);
      return result;
    },
  };
});

vi.mock("node:fs", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:fs")>();
  return {
    ...original,
    watch: (...args: Parameters<typeof original.watch>): ReturnType<typeof original.watch> => {
      const listener = args.at(-1);
      if (typeof listener !== "function") return original.watch(...args);
      const watcher = Reflect.apply(original.watch, original, [
        ...args.slice(0, -1),
        (event: string, filename: string | Buffer | null) => {
          watchReceipts.callbackFilename = filename;
          try {
            Reflect.apply(listener, undefined, [event, filename]);
          } finally {
            watchReceipts.callbackFilename = undefined;
          }
          watchReceipts.reports.get(String(filename))?.();
        },
      ]);
      watchReceipts.afterStart?.();
      return watcher;
    },
  };
});

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFSP>();
  return { ...actual, realpath: vi.fn(actual.realpath), open: vi.fn(actual.open) };
});

const injectShortReads = Effect.fn("injectShortReads")(function* (target: string) {
  const native = yield* Effect.promise(() => vi.importActual<typeof NodeFSP>("node:fs/promises"));
  const open = vi.mocked(NodeFSP.open).mockImplementation(async (path, flags, mode) => {
    const handle = await native.open(path, flags, mode);
    if (path === target) {
      const read = handle.read.bind(handle);
      Object.defineProperty(handle, "read", {
        value: (buffer: Uint8Array, offset: number, length: number, position: number) =>
          read(buffer, offset, Math.min(length, 2), position),
      });
    }
    return handle;
  });
  yield* Effect.addFinalizer(() => Effect.sync(() => open.mockImplementation(native.open)));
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
    Layer.unwrap(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-workspace-files-test-" });
        const canonical = yield* fs.realPath(directory);
        return ServerConfig.layerTest(
          process.cwd(),
          canonical,
          publicationHelper === undefined ? {} : { filePublicationHelperPath: publicationHelper },
        );
      }),
    ),
  ),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodePlatformCrypto.layer)),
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

const makeWslHost = Effect.gen(function* () {
  const { mountRoot, underWsl } = yield* makeFakeWslHost;
  const service = yield* underWsl(
    WorkspaceFileSystem.make.pipe(Effect.provide(layerKnownWorkspacesTest)),
  );
  return { mountRoot, service, underWsl };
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
  describe("readFile", () => {
    // Windows cannot hold a file name that ends in a space.
    it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
      "reads the file a path names when a sibling differs only by a trailing space",
      () =>
        Effect.gen(function* () {
          const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
          const path = yield* Path.Path;
          const cwd = yield* makeTempDir;
          yield* writeTextFile(cwd, "notes.md", "plain\n");
          yield* writeTextFile(cwd, "notes.md ", "spaced\n");

          const spaced = yield* workspaceFileSystem.readFile({ cwd, relativePath: "notes.md " });
          const plain = yield* workspaceFileSystem.readFile({ cwd, relativePath: "notes.md" });
          const absolute = yield* workspaceFileSystem.viewFile({
            cwd,
            relativePath: path.join(cwd, "notes.md "),
          });

          expect([spaced.relativePath, spaced.contents]).toEqual(["notes.md ", "spaced\n"]);
          expect([plain.relativePath, plain.contents]).toEqual(["notes.md", "plain\n"]);
          expect(absolute.contents).toBe("spaced\n");
        }),
    );

    it.effect("detects an extensionless script and image without returning their contents", () =>
      Effect.gen(function* () {
        const service = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        const script = "#!/usr/bin/env python3\nprint('hello')\n";
        yield* writeTextFile(cwd, "run", script);
        const nodeScript =
          "#!/opt/python-tools/bin/node --conditions=python\nconsole.log('hello')\n";
        yield* writeTextFile(cwd, "run-node", nodeScript);
        const envNodeScript =
          "#!/usr/bin/env -S LABEL='python script' node --conditions=python\nconsole.log('hello')\n";
        yield* writeTextFile(cwd, "run-env-node", envNodeScript);
        const envSplitStringScript = "#!/usr/bin/env --split-string=node\nconsole.log('hello')\n";
        yield* writeTextFile(cwd, "run-env-split-string", envSplitStringScript);
        const envUnsetScript = "#!/usr/bin/env -u FOO node\nconsole.log('hello')\n";
        yield* writeTextFile(cwd, "run-env-unset", envUnsetScript);
        const envGroupedUnsetScript =
          "#!/usr/bin/env -S -iu PYTHONPATH node\nconsole.log('hello')\n";
        yield* writeTextFile(cwd, "run-env-grouped-unset", envGroupedUnsetScript);
        const envArgv0Script = "#!/usr/bin/env -a myapp node\nconsole.log('hello')\n";
        yield* writeTextFile(cwd, "run-env-argv0", envArgv0Script);
        const envLongArgv0Script = "#!/usr/bin/env --argv0 myapp node\nconsole.log('hello')\n";
        yield* writeTextFile(cwd, "run-env-long-argv0", envLongArgv0Script);
        const image = path.join(cwd, "image");
        yield* fs.writeFile(
          image,
          new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        );
        const archive = path.join(cwd, "archive");
        const emptyZip = new Uint8Array(22);
        emptyZip.set([0x50, 0x4b, 0x05, 0x06]);
        yield* fs.writeFile(archive, emptyZip);
        expect(
          (yield* service.getMetadata({
            paths: [
              path.join(cwd, "run"),
              path.join(cwd, "run-node"),
              path.join(cwd, "run-env-node"),
              path.join(cwd, "run-env-split-string"),
              path.join(cwd, "run-env-unset"),
              path.join(cwd, "run-env-grouped-unset"),
              path.join(cwd, "run-env-argv0"),
              path.join(cwd, "run-env-long-argv0"),
              image,
              archive,
            ],
          })).entries,
        ).toEqual([
          { kind: "file", byteLength: script.length, mimeType: "text/x-python" },
          { kind: "file", byteLength: nodeScript.length, mimeType: "text/javascript" },
          { kind: "file", byteLength: envNodeScript.length, mimeType: "text/javascript" },
          { kind: "file", byteLength: envSplitStringScript.length, mimeType: "text/javascript" },
          { kind: "file", byteLength: envUnsetScript.length, mimeType: "text/javascript" },
          { kind: "file", byteLength: envGroupedUnsetScript.length, mimeType: "text/javascript" },
          { kind: "file", byteLength: envArgv0Script.length, mimeType: "text/javascript" },
          { kind: "file", byteLength: envLongArgv0Script.length, mimeType: "text/javascript" },
          { kind: "file", byteLength: 8, mimeType: "image/png" },
          { kind: "file", byteLength: 22, mimeType: "application/zip" },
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

    it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
      "reports a Windows drive path under WSL as the file it maps to",
      () =>
        Effect.gen(function* () {
          const { mountRoot, service, underWsl } = yield* makeWslHost;
          yield* writeTextFile(mountRoot, "c/Users/me/Documents/notes.md", "# Notes\n");

          const { entries } = yield* underWsl(
            service.getMetadata({
              paths: [
                "C:\\Users\\me\\Documents\\notes.md",
                "C:/Users/me/Documents/notes.md",
                "C:/Users/me/Documents/notes\u0000.md",
              ],
            }),
          );

          expect(entries).toEqual([
            { kind: "file", byteLength: 8 },
            { kind: "file", byteLength: 8 },
            null,
          ]);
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
          // SCIENT-FORK: a revision-checked save needs a well-formed token.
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

    it.effect("reports an optional file as absent when the workspace root was removed", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const path = yield* Path.Path;
        const cwd = path.join(yield* makeTempDir, "removed-worktree");

        const result = yield* workspaceFileSystem.readFile({
          cwd,
          relativePath: "t3.json",
          allowMissing: true,
        });
        // SCIENT-FORK:START — Scient's absent result carries its revision and read-only flag, and
        // a required read fails at Scient's settled-read root check.
        expect(result).toEqual({
          relativePath: "t3.json",
          contents: "",
          byteLength: 0,
          truncated: false,
          exists: false,
          revision: PROJECT_MISSING_FILE_REVISION,
          readOnly: true,
        });

        const error = yield* workspaceFileSystem
          .readFile({ cwd, relativePath: "t3.json" })
          .pipe(Effect.flip);
        expect(error).toMatchObject({ _tag: "WorkspaceRootNotExistsError" });
        // SCIENT-FORK:END
      }),
    );

    it.effect("finishes short reads before decoding UTF-8 text", () =>
      Effect.gen(function* () {
        const files = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fs = yield* FileSystem.FileSystem;
        const cwd = yield* makeTempDir;
        const contents = "A café 🐈\n";
        yield* writeTextFile(cwd, "short.txt", contents);
        const target = yield* fs.realPath(`${cwd}/short.txt`);
        yield* injectShortReads(target);
        expect(yield* files.readFile({ cwd, relativePath: "short.txt" })).toEqual({
          relativePath: "short.txt",
          contents,
          revision: expect.any(String),
          byteLength: Buffer.byteLength(contents),
          truncated: false,
        });
      }),
    );

    it.effect("rejects binary bytes delivered after an initial short read", () =>
      Effect.gen(function* () {
        const files = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fs = yield* FileSystem.FileSystem;
        const cwd = yield* makeTempDir;
        yield* writeTextFile(cwd, "short.txt", "ab\0cd");
        const target = yield* fs.realPath(`${cwd}/short.txt`);
        yield* injectShortReads(target);
        const error = yield* files.readFile({ cwd, relativePath: "short.txt" }).pipe(Effect.flip);
        expect(error).toBeInstanceOf(WorkspaceFileSystem.WorkspaceBinaryFileError);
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
          revision: expect.stringMatching(/^sha256:[0-9a-f]{64}$/u),
          readOnly: true,
          outsideWorkspace: true,
        });

        // An absolute spelling of a workspace file is read-only for being
        // addressed that way; it is not outside the workspace.
        yield* writeTextFile(cwd, "inside.md", "# Inside\n");
        const inside = yield* workspaceFileSystem.viewFile({
          cwd,
          relativePath: path.join(cwd, "inside.md"),
        });
        expect(inside.readOnly).toBe(true);
        expect(inside).not.toHaveProperty("outsideWorkspace");
        for (const relativePath of whitespaceFilePaths) {
          yield* writeTextFile(outsideDir, relativePath, "whitespace file");
          const requestedPath = path.join(outsideDir, relativePath);
          const read = yield* workspaceFileSystem.readFile({ cwd, relativePath: requestedPath });
          expect(read.contents).toBe("whitespace file");
          expect(read.relativePath).toBe(requestedPath);
        }
      }),
    );

    it.effect("reads files whose native realpath fails, as on rclone WinFsp drives", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        const outsideDir = yield* makeTempDir;
        yield* writeTextFile(cwd, "notes.md", "# Notes\n");
        yield* writeTextFile(outsideDir, "report.md", "# Report\n");
        const native = yield* Effect.promise(() =>
          vi.importActual<typeof NodeFSP>("node:fs/promises"),
        );
        const realpath = vi
          .mocked(NodeFSP.realpath)
          .mockClear()
          .mockRejectedValue(
            Object.assign(new Error("UNKNOWN: unknown error, realpath"), { code: "UNKNOWN" }),
          );
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => realpath.mockImplementation(native.realpath)),
        );

        const relative = yield* workspaceFileSystem.readFile({ cwd, relativePath: "notes.md" });
        const absolute = yield* workspaceFileSystem.readFile({
          cwd,
          relativePath: path.join(outsideDir, "report.md"),
        });

        expect(relative.contents).toBe("# Notes\n");
        expect(absolute.contents).toBe("# Report\n");
        expect(realpath).toHaveBeenCalled();
      }),
    );

    it.effect.each(["~/.claude/CLAUDE.md", "~\\.claude/CLAUDE.md"])(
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
            readOnly: true,
            outsideWorkspace: true,
            revision: expect.stringMatching(/^sha256:/),
            byteLength: 8,
            truncated: false,
          });
        }),
    );

    it.effect("keeps absent host files read-only when allowMissing is requested", () =>
      Effect.gen(function* () {
        const workspace = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const cwd = yield* makeTempDir;
        const home = yield* makeTempDir;
        const result = yield* workspace
          .readFile({
            cwd,
            relativePath: "~/missing/file.md",
            allowMissing: true,
          })
          .pipe(Effect.provideService(HostProcess.HomeDirectory, home));
        expect(result).toEqual({
          relativePath: "~/missing/file.md",
          contents: "",
          byteLength: 0,
          truncated: false,
          exists: false,
          revision: "missing",
          readOnly: true,
          outsideWorkspace: true,
        });
      }),
    );

    it.effect.skipIf(!symlinksSupported)(
      "does not mistake a dangling home symlink for an absent allowMissing file",
      () =>
        Effect.gen(function* () {
          const workspace = yield* WorkspaceFileSystem.WorkspaceFileSystem;
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const cwd = yield* makeTempDir;
          const home = yield* makeTempDir;
          yield* fs.symlink(path.join(home, "absent"), path.join(home, "dangling"));
          const error = yield* workspace
            .readFile({
              cwd,
              relativePath: "~/dangling/note.md",
              allowMissing: true,
            })
            .pipe(Effect.provideService(HostProcess.HomeDirectory, home), Effect.flip);
          expect(error._tag).toBe("WorkspaceFileSystemOperationError");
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

    it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
      "rejects a FIFO without blocking on open",
      () =>
        Effect.gen(function* () {
          const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
          const path = yield* Path.Path;
          const cwd = yield* makeTempDir;
          const outsideDir = yield* makeTempDir;
          const fifoPath = path.join(outsideDir, "pipe");
          yield* Effect.promise(
            () =>
              new Promise<void>((resolve, reject) =>
                NodeChildProcess.execFile("mkfifo", [fifoPath], (error) =>
                  error ? reject(error) : resolve(),
                ),
              ),
          );

          const error = yield* workspaceFileSystem
            .readFile({ cwd, relativePath: fifoPath })
            .pipe(Effect.flip);

          expect(error).toBeInstanceOf(WorkspaceFileSystem.WorkspacePathNotFileError);
        }),
    );

    it.effect("refuses relative traversal to an existing outside file", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const path = yield* Path.Path;
        const root = yield* makeTempDir;
        const cwd = path.join(root, "project");
        yield* writeTextFile(cwd, "inside.md", "inside");
        yield* writeTextFile(root, "escape.md", "outside");

        const error = yield* workspaceFileSystem
          .readFile({ cwd, relativePath: "../escape.md" })
          .pipe(Effect.flip);

        expect(error).toBeInstanceOf(WorkspacePaths.WorkspacePathOutsideRootError);
        expect(error).toMatchObject({ workspaceRoot: cwd, relativePath: "../escape.md" });
      }),
    );

    it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
      "reads a Windows drive path under WSL from where wslpath mounts it",
      () =>
        Effect.gen(function* () {
          const { mountRoot, service, underWsl } = yield* makeWslHost;
          const cwd = yield* makeTempDir;
          yield* writeTextFile(mountRoot, "c/Users/me/Documents/notes.md", "# Notes\n");

          for (const relativePath of [
            "C:\\Users\\me\\Documents\\notes.md",
            "C:/Users/me/Documents/notes.md",
          ]) {
            const result = yield* underWsl(service.readFile({ cwd, relativePath }));
            expect(result).toMatchObject({ contents: "# Notes\n", truncated: false });
          }
        }),
    );

    // SCIENT-FORK:START — mapped host reads retain viewer authority and raw-byte revisions.
    it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
      "keeps WSL host paths read-only and marks only outside files as outside the workspace",
      () =>
        Effect.gen(function* () {
          const { mountRoot, service, underWsl } = yield* makeWslHost;
          const path = yield* Path.Path;
          const outside = yield* makeTempDir;
          const inside = path.join(mountRoot, "c/Users/me/Documents");
          yield* writeTextFile(inside, "notes.md", "# Notes\n");

          for (const relativePath of [
            "C:\\Users\\me\\Documents\\notes.md",
            "C:/Users/me/Documents/notes.md",
          ]) {
            for (const method of ["readFile", "viewFile"] as const) {
              for (const cwd of [inside, outside]) {
                const result = yield* underWsl(service[method]({ cwd, relativePath }));
                expect(result).toMatchObject({
                  relativePath,
                  contents: "# Notes\n",
                  readOnly: true,
                  revision: WorkspaceFileMutations.revisionForBytes(
                    new TextEncoder().encode("# Notes\n"),
                  ),
                });
                expect(result.outsideWorkspace === true).toBe(cwd === outside);
              }
            }
          }
        }),
    );

    it.effect("keeps a BOM through revision-checked saves and mutation replay", () =>
      Effect.gen(function* () {
        const service = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        yield* writeTextFile(cwd, "bom.ts", "\uFEFFexport const answer = 42;\n");
        const read = yield* service.readFile({ cwd, relativePath: "bom.ts" });
        expect(read.contents).toBe("export const answer = 42;\n");
        const input = {
          cwd,
          relativePath: "bom.ts",
          contents: read.contents.replace("42", "43"),
          expectedRevision: read.revision,
          mutationId: NodeCrypto.randomUUID(),
        };
        const saved = yield* service.writeFile(input);
        // Another program drops the BOM before the retry arrives; the retry still replays.
        const written = yield* fs.readFile(path.join(cwd, "bom.ts"));
        yield* fs.writeFile(path.join(cwd, "bom.ts"), written.subarray(3));
        const replay = yield* service.writeFile(input);
        yield* fs.writeFile(path.join(cwd, "bom.ts"), written);
        const bytes = yield* fs.readFile(path.join(cwd, "bom.ts"));
        expect([...bytes]).toEqual([
          ...new TextEncoder().encode("\uFEFFexport const answer = 43;\n"),
        ]);
        expect(saved.revision).toBe(WorkspaceFileMutations.revisionForBytes(bytes));
        expect(replay).toEqual(saved);
        const alreadyPrefixed = "\uFEFFexport const answer = 44;\n";
        yield* service.writeFile({
          cwd,
          relativePath: "bom.ts",
          contents: alreadyPrefixed,
          expectedRevision: saved.revision,
        });
        // Compare bytes: decoding to a string drops a leading BOM.
        expect([...(yield* fs.readFile(path.join(cwd, "bom.ts")))]).toEqual([
          ...new TextEncoder().encode(alreadyPrefixed),
        ]);
      }),
    );
    // SCIENT-FORK:END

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

    // This resolves inside the project, but Windows reads `\\?\` paths as
    // written, so realpath on the raw string signed in to attacker.test.
    it.effect.each(["readFile", "viewFile"] as const)(
      "%s reads the network path it checked",
      (method) =>
        Effect.gen(function* () {
          const resources = yield* Effect.acquireRelease(
            Effect.sync(() => new DisposableStack()),
            (stack) => Effect.sync(() => stack.dispose()),
          );
          // Native settlement is covered separately; this Win32 probe must not touch its UNC root.
          const makeMutations = WorkspaceFileMutations.makeWorkspaceFileMutations;
          resources.use(
            vi
              .spyOn(WorkspaceFileMutations, "makeWorkspaceFileMutations")
              .mockImplementation((deps) =>
                makeMutations(deps).pipe(
                  Effect.map(
                    (methods) =>
                      ({
                        ...methods,
                        withSettledWorkspaceRead: (_input, read) =>
                          read(null, { currentMissing: false }),
                      }) satisfies typeof methods,
                  ),
                ),
              ),
          );
          const fs = yield* FileSystem.FileSystem;
          const workspaceFileSystem = yield* WorkspaceFileSystem.make.pipe(
            Effect.provideService(
              FileSystem.FileSystem,
              FileSystem.FileSystem.of({ ...fs, exists: () => Effect.succeed(false) }),
            ),
            Effect.provide(Layer.merge(layerKnownWorkspacesTest, NodePath.layerWin32)),
          );
          // Rejects without touching the filesystem, so a Windows runner never looks the share up.
          const realpath = resources.use(
            vi
              .spyOn(NodeFSP, "realpath")
              .mockRejectedValue(Object.assign(new Error("ENOENT"), { code: "ENOENT" })),
          );

          yield* workspaceFileSystem[method]({
            cwd: "\\\\?\\UNC\\nas.test\\share\\project",
            relativePath: "\\\\?\\UNC\\attacker.test\\s\\..\\..\\nas.test\\share\\project\\a.md",
          }).pipe(Effect.exit);

          expect(realpath.mock.calls.map(([target]) => target)).toEqual([
            "\\\\?\\UNC\\nas.test\\share\\project\\a.md",
          ]);
        }).pipe(Effect.scoped),
    );

    // Resolving `..` before realpath would read beside the link instead of its target.
    // Windows collapses `..` before the filesystem sees a path, so it has no such reads.
    it.effect.skipIf(!symlinksSupported || HostProcess.Platform.defaultValue() === "win32")(
      "reads `..` after a link from the link's target",
      () =>
        Effect.gen(function* () {
          const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const root = yield* makeTempDir;
          yield* writeTextFile(root, "target/parent.md", "beside the target\n");
          yield* writeTextFile(root, "parent.md", "beside the link\n");
          yield* fs.makeDirectory(path.join(root, "target", "child"));
          yield* fs.symlink(path.join(root, "target", "child"), path.join(root, "link"));

          const result = yield* workspaceFileSystem.readFile({
            cwd: root,
            relativePath: `${root}/link/../parent.md`,
          });

          expect(result.contents).toBe("beside the target\n");
        }),
    );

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

          const result = yield* workspaceFileSystem.viewFile({
            cwd,
            relativePath: "_files/specs/design.md",
          });
          expect(result).toMatchObject({
            relativePath: "_files/specs/design.md",
            contents: "outside\n",
            readOnly: true,
          });

          const inside = yield* workspaceFileSystem.viewFile({ cwd, relativePath: "inside.md" });
          expect(inside.readOnly).toBeUndefined();

          const missing = yield* workspaceFileSystem.viewFile({
            cwd,
            relativePath: "_files/missing/t3.json",
            allowMissing: true,
          });
          expect(missing.exists).toBe(false);
          const contained = yield* workspaceFileSystem
            .readFile({
              cwd,
              relativePath: "_files/specs/design.md",
            })
            .pipe(Effect.flip);
          expect(contained._tag).toBe("WorkspaceFilePathEscapeError");
        }),
    );

    // Viewing never depends on the project boundary: through viewFile the same
    // outside file reads identically whichever way the path is spelled, and
    // never editably. readFile, which everything else uses, still refuses.
    it.effect("reads an outside file read-only through a path that climbs out of the root", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        const outsideDir = yield* makeTempDir;
        yield* writeTextFile(outsideDir, "review-notes.md", "# Notes\n");
        const absolutePath = path.join(outsideDir, "review-notes.md");
        const climbingPath = path.relative(cwd, absolutePath);
        expect(climbingPath.startsWith("..")).toBe(true);

        const byAbsolutePath = yield* workspaceFileSystem.viewFile({
          cwd,
          relativePath: absolutePath,
        });
        const byClimbingPath = yield* workspaceFileSystem.viewFile({
          cwd,
          relativePath: climbingPath,
        });

        expect(byClimbingPath).toEqual({ ...byAbsolutePath, relativePath: climbingPath });
        expect(byClimbingPath).toMatchObject({ contents: "# Notes\n", readOnly: true });
      }),
    );

    it.effect.skipIf(!symlinksSupported)(
      "reads a symlink that leads out of the root as its target, read-only",
      () =>
        Effect.gen(function* () {
          const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const cwd = yield* makeTempDir;
          const outsideDir = yield* makeTempDir;
          yield* writeTextFile(outsideDir, "notes.txt", "outside\n");
          const absolutePath = path.join(outsideDir, "notes.txt");
          yield* fileSystem.symlink(absolutePath, path.join(cwd, "linked-notes.txt"));

          const byAbsolutePath = yield* workspaceFileSystem.viewFile({
            cwd,
            relativePath: absolutePath,
          });
          const bySymlink = yield* workspaceFileSystem.viewFile({
            cwd,
            relativePath: "linked-notes.txt",
          });

          expect(bySymlink).toEqual({ ...byAbsolutePath, relativePath: "linked-notes.txt" });
          expect(bySymlink).toMatchObject({ contents: "outside\n", readOnly: true });
        }),
    );

    it.effect("marks in-workspace symlink reads as read-only", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        yield* writeTextFile(cwd, "managed/source.txt", "managed\n");
        yield* fileSystem.symlink(
          path.join(cwd, "managed/source.txt"),
          path.join(cwd, "source-link.txt"),
        );

        const result = yield* workspaceFileSystem.readFile({
          cwd,
          relativePath: "source-link.txt",
        });

        expect(result).toMatchObject({
          relativePath: "source-link.txt",
          contents: "managed\n",
          readOnly: true,
        });
        // Read-only for being reached through a link, not for where it lives.
        expect(result).not.toHaveProperty("outsideWorkspace");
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

    it.effect("keeps PDF bytes out of the text readFile path", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        yield* fileSystem.writeFile(
          path.join(cwd, "paper.pdf"),
          Uint8Array.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37, 0x0a, 0]),
        );

        const error = yield* workspaceFileSystem
          .readFile({ cwd, relativePath: "paper.pdf" })
          .pipe(Effect.flip);

        expect(error).toBeInstanceOf(WorkspaceFileSystem.WorkspaceBinaryFileError);
        expect("contents" in error).toBe(false);
      }),
    );

    it.effect("returns an absent optional file without any failed spans", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const cwd = yield* makeTempDir;
        const spans: Array<Tracer.NativeSpan> = [];
        const tracer = Tracer.make({
          span: (options) => {
            const span = new Tracer.NativeSpan(options);
            spans.push(span);
            return span;
          },
        });

        const result = yield* workspaceFileSystem
          .readFile(Object.assign({ cwd, relativePath: "t3.json" }, { allowMissing: true }))
          .pipe(Effect.withTracer(tracer), Effect.exit);

        expect(spans.length).toBeGreaterThan(0);
        // Diagnostics counts nested failures even when the outer read recovers.
        expect
          .soft(
            spans
              .filter((span) => span.status._tag === "Ended" && Exit.isFailure(span.status.exit))
              .map((span) => span.name),
          )
          .toEqual([]);
        expect(result).toEqual(
          Exit.succeed({
            relativePath: "t3.json",
            contents: "",
            byteLength: 0,
            truncated: false,
            exists: false,
            revision: "missing",
            readOnly: true,
          }),
        );
      }),
    );
  });

  describe("watchFile", () => {
    it.effect("emits a coalesced hint only when the selected file changes", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const cwd = yield* makeTempDir;
        yield* writeTextFile(cwd, "analysis.m", "answer = 1;\n");
        yield* writeTextFile(cwd, "notes.txt", "unchanged\n");

        const event = yield* awaitWatchHint(
          {
            hint: "The hint for analysis.m",
            reported: "analysis.m",
            reports: watchReceipts.reports,
            directory: cwd,
          },
          workspaceFileSystem.watchFile({ cwd, relativePath: "analysis.m" }).pipe(
            Stream.tap((event) =>
              event._tag === "watch-ready"
                ? Effect.gen(function* () {
                    yield* syncNativeWatch(watchReceipts.reports, cwd);
                    yield* writeTextFile(cwd, "notes.txt", "unrelated\n");
                    yield* writeTextFile(cwd, "analysis.m", "answer = 2;\n");
                  })
                : Effect.void,
            ),
            Stream.filter((event) => event._tag === "file-changed"),
            Stream.runHead,
          ),
        );

        expect(event).toEqual(Option.some({ _tag: "file-changed", relativePath: "analysis.m" }));
      }),
    );

    // Windows cannot hold a file name that ends in a space.
    it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
      "watches the file a path names, not a sibling without its trailing space",
      () =>
        Effect.gen(function* () {
          const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
          const path = yield* Path.Path;
          const cwd = yield* makeTempDir;
          yield* writeTextFile(cwd, "notes.md", "plain\n");
          yield* writeTextFile(cwd, "notes.md ", "spaced\n");
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              watchReceipts.afterStart = undefined;
              watchReceipts.afterOffer = undefined;
            }),
          );

          // Workspace-relative and absolute spellings both name the spaced file.
          for (const relativePath of ["notes.md ", path.join(cwd, "notes.md ")]) {
            const started = Promise.withResolvers<void>();
            const ready = yield* Deferred.make<void>();
            const firstHint = yield* Deferred.make<unknown>();
            let counting = false;
            watchReceipts.afterStart = () => started.resolve();
            const watching = yield* Effect.forkChild(
              workspaceFileSystem.watchFile({ cwd, relativePath }).pipe(
                Stream.runForEach((event) => {
                  if (event._tag === "watch-ready") return Deferred.succeed(ready, undefined);
                  return counting ? Deferred.succeed(firstHint, event) : Effect.void;
                }),
              ),
              { startImmediately: true },
            );
            yield* Effect.promise(() => started.promise).pipe(
              within(`native watch registration for ${JSON.stringify(relativePath)}`),
            );
            yield* TestClock.adjust("100 millis");
            yield* Deferred.await(ready).pipe(
              within(`watch-ready for ${JSON.stringify(relativePath)}`),
            );
            // Changes made before the watch started can still be reported; flush them uncounted.
            yield* syncNativeWatch(watchReceipts.reports, cwd);
            yield* TestClock.adjust("100 millis");
            counting = true;
            // Pending publication settlement must not hide a wrongly queued hint.
            const unrelatedHints: unknown[] = [];
            const selectedHints: unknown[] = [];
            watchReceipts.afterOffer = (event, filename) => {
              if (filename?.toString() === "notes.md") unrelatedHints.push(event);
              if (filename?.toString() === "notes.md ") selectedHints.push(event);
            };
            yield* awaitNativeReport(
              watchReceipts.reports,
              "notes.md",
              writeTextFile(cwd, "notes.md", "plain, edited\n"),
            );
            yield* TestClock.adjust("250 millis");
            expect(unrelatedHints).not.toContainEqual(
              expect.objectContaining({ _tag: "file-changed" }),
            );
            yield* awaitNativeReport(
              watchReceipts.reports,
              "notes.md ",
              writeTextFile(cwd, "notes.md ", "spaced, edited\n"),
            );
            yield* TestClock.adjust("100 millis");
            expect(
              yield* Deferred.await(firstHint).pipe(
                within(`hint for ${JSON.stringify(relativePath)} after its native report`),
              ),
            ).toEqual({
              _tag: "file-changed",
              relativePath,
            });
            yield* Fiber.interrupt(watching);
            expect(selectedHints).toContainEqual({ _tag: "file-changed", relativePath });
            watchReceipts.afterOffer = undefined;
            expect(yield* workspaceFileSystem.viewFile({ cwd, relativePath })).toMatchObject({
              contents: "spaced, edited\n",
            });
            yield* writeTextFile(cwd, "notes.md ", "spaced\n");
          }
        }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
    );

    it.effect("emits a hint when the selected file is removed", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        yield* writeTextFile(cwd, "analysis.m", "answer = 1;\n");

        const event = yield* awaitWatchHint(
          {
            hint: "The hint for removing analysis.m",
            reported: "analysis.m",
            reports: watchReceipts.reports,
            directory: cwd,
          },
          workspaceFileSystem.watchFile({ cwd, relativePath: "analysis.m" }).pipe(
            Stream.tap((event) =>
              event._tag === "watch-ready"
                ? syncNativeWatch(watchReceipts.reports, cwd).pipe(
                    Effect.andThen(fileSystem.remove(path.join(cwd, "analysis.m"))),
                  )
                : Effect.void,
            ),
            Stream.filter((event) => event._tag === "file-changed"),
            Stream.runHead,
          ),
        );

        expect(event).toEqual(Option.some({ _tag: "file-changed", relativePath: "analysis.m" }));
      }),
    );

    it.effect("keeps watching a missing file so recreation can recover the viewer", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const cwd = yield* makeTempDir;

        const event = yield* awaitWatchHint(
          {
            hint: "The hint for creating analysis.m",
            reported: "analysis.m",
            reports: watchReceipts.reports,
            directory: cwd,
          },
          workspaceFileSystem.watchFile({ cwd, relativePath: "analysis.m" }).pipe(
            Stream.tap((event) =>
              event._tag === "watch-ready"
                ? syncNativeWatch(watchReceipts.reports, cwd).pipe(
                    Effect.andThen(writeTextFile(cwd, "analysis.m", "answer = 2;\n")),
                  )
                : Effect.void,
            ),
            Stream.filter((event) => event._tag === "file-changed"),
            Stream.runHead,
          ),
        );

        expect(event).toEqual(Option.some({ _tag: "file-changed", relativePath: "analysis.m" }));
      }),
    );

    it.effect("continues watching across deletion and recreation", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        const absolutePath = path.join(cwd, "analysis.m");
        yield* writeTextFile(cwd, "analysis.m", "answer = 1;\n");
        let observedChanges = 0;

        const events = yield* awaitWatchHint(
          {
            hint: "The hints for deleting and recreating analysis.m",
            reported: "analysis.m",
            reports: watchReceipts.reports,
            directory: cwd,
          },
          workspaceFileSystem.watchFile({ cwd, relativePath: "analysis.m" }).pipe(
            Stream.tap((event) => {
              if (event._tag === "watch-ready")
                return syncNativeWatch(watchReceipts.reports, cwd).pipe(
                  Effect.andThen(fileSystem.remove(absolutePath)),
                );
              observedChanges += 1;
              return observedChanges === 1
                ? writeTextFile(cwd, "analysis.m", "answer = 2;\n")
                : Effect.void;
            }),
            Stream.filter((event) => event._tag === "file-changed"),
            Stream.take(2),
            Stream.runCollect,
          ),
        );

        expect([...events]).toEqual([
          { _tag: "file-changed", relativePath: "analysis.m" },
          { _tag: "file-changed", relativePath: "analysis.m" },
        ]);
        expect(yield* fileSystem.readFileString(absolutePath)).toBe("answer = 2;\n");
      }),
    );

    it.effect("finds its file again after the folder is deleted and comes back", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        const relativePath = "paper/main.tex";
        yield* writeTextFile(cwd, relativePath, "first\n");
        let step = 0;

        yield* workspaceFileSystem.watchFile({ cwd, relativePath }).pipe(
          Stream.tap((event) => {
            if (step === 0 && event._tag === "watch-ready") {
              step = 1;
              return fileSystem.remove(path.join(cwd, "paper"), { recursive: true });
            }
            if (step === 1 && event._tag === "file-changed") {
              step = 2;
              return writeTextFile(cwd, relativePath, "back\n");
            }
            if (step === 2 && event._tag === "watch-ready") step = 3;
            else if (step === 3 && event._tag === "file-changed") {
              step = 4;
              return writeTextFile(cwd, relativePath, "edited after coming back\n");
            } else if (step === 4 && event._tag === "file-changed") step = 5;
            return Effect.void;
          }),
          Stream.takeUntil(() => step === 5),
          Stream.runDrain,
        );

        expect(step).toBe(5);
      }),
    );

    it.effect("waits for a folder that is not there yet", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const cwd = yield* makeTempDir;
        const relativePath = "paper/main.tex";

        const event = yield* workspaceFileSystem.watchFile({ cwd, relativePath }).pipe(
          Stream.tap((event) =>
            event._tag === "watch-ready" ? writeTextFile(cwd, relativePath, "here\n") : Effect.void,
          ),
          Stream.filter((event) => event._tag === "file-changed"),
          Stream.runHead,
        );

        expect(event).toEqual(Option.some({ _tag: "file-changed", relativePath }));
      }),
    );

    it.effect("follows in-workspace file symlinks to their real target", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        yield* writeTextFile(cwd, "sources/analysis.m", "answer = 1;\n");
        yield* fileSystem.symlink(
          path.join(cwd, "sources/analysis.m"),
          path.join(cwd, "analysis.m"),
        );

        const event = yield* awaitWatchHint(
          {
            hint: "The hint for the linked sources/analysis.m",
            reported: "analysis.m",
            reports: watchReceipts.reports,
            directory: path.join(cwd, "sources"),
          },
          workspaceFileSystem.watchFile({ cwd, relativePath: "analysis.m" }).pipe(
            Stream.tap((event) =>
              event._tag === "watch-ready"
                ? syncNativeWatch(watchReceipts.reports, path.join(cwd, "sources")).pipe(
                    Effect.andThen(writeTextFile(cwd, "sources/analysis.m", "answer = 2;\n")),
                  )
                : Effect.void,
            ),
            Stream.filter((event) => event._tag === "file-changed"),
            Stream.runHead,
          ),
        );

        expect(event).toEqual(Option.some({ _tag: "file-changed", relativePath: "analysis.m" }));
      }),
    );

    it.effect("watches files outside the workspace however the path is spelled", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        const outsideDir = yield* makeTempDir;
        yield* writeTextFile(outsideDir, "analysis.m", "answer = 1;\n");
        const absolutePath = path.join(outsideDir, "analysis.m");
        const spellings = [absolutePath, path.relative(cwd, absolutePath)];
        if (symlinksSupported) {
          yield* fileSystem.symlink(absolutePath, path.join(cwd, "analysis.m"));
          spellings.push("analysis.m");
        }

        for (const [index, relativePath] of spellings.entries()) {
          const event = yield* awaitWatchHint(
            {
              hint: `The hint for ${relativePath}`,
              reported: "analysis.m",
              reports: watchReceipts.reports,
              directory: outsideDir,
            },
            workspaceFileSystem.watchFile({ cwd, relativePath }).pipe(
              Stream.tap((event) =>
                event._tag === "watch-ready"
                  ? syncNativeWatch(watchReceipts.reports, outsideDir).pipe(
                      Effect.andThen(
                        writeTextFile(outsideDir, "analysis.m", `answer = ${index + 2};\n`),
                      ),
                    )
                  : Effect.void,
              ),
              Stream.filter((event) => event._tag === "file-changed"),
              Stream.runHead,
            ),
          );

          expect(event).toEqual(Option.some({ _tag: "file-changed", relativePath }));
        }
      }),
    );
  });

  describe("writeFile", () => {
    it.effect("saves changed bytes through the real workspace service", () =>
      Effect.gen(function* () {
        const api = yield* WorkspaceFileSystem.WorkspaceFileSystem,
          fs = yield* FileSystem.FileSystem,
          path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        yield* writeTextFile(cwd, "main.tex", "A");
        const original = yield* api.readFile({ cwd, relativePath: "main.tex" });
        const result = yield* api.writeFile({
          cwd,
          relativePath: "main.tex",
          contents: "C",
          expectedRevision: original.revision,
          mutationId: "ordinary-save",
        });
        expect(result.revision).toBe(
          `sha256:${NodeCrypto.createHash("sha256").update("C").digest("hex")}`,
        );
        expect(yield* fs.readFileString(path.join(cwd, "main.tex"))).toBe("C");
      }),
    );
    it.effect("creates exclusively and refuses to replace an existing file", () =>
      Effect.gen(function* () {
        const api = yield* WorkspaceFileSystem.WorkspaceFileSystem,
          fs = yield* FileSystem.FileSystem,
          path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        const result = yield* api
          .writeFile({
            cwd,
            relativePath: "nested/main.tex",
            contents: "A",
            createOnly: true,
            mutationId: "create",
          })
          .pipe(Effect.result);
        expect(result._tag).toBe("Success");
        expect(yield* fs.readFileString(path.join(cwd, "nested/main.tex"))).toBe("A");
        const refused = yield* api
          .writeFile({
            cwd,
            relativePath: "nested/main.tex",
            contents: "B",
            createOnly: true,
            mutationId: "other",
          })
          .pipe(Effect.result);
        expect(refused._tag).toBe("Failure");
        if (refused._tag === "Failure")
          expect(refused.failure).toMatchObject({ _tag: "WorkspaceFileExistsError" });
        expect(yield* fs.readFileString(path.join(cwd, "nested/main.tex"))).toBe("A");
      }),
    );
    it.effect("rejects absolute and escaping targets without creating an outside file", () =>
      Effect.gen(function* () {
        const api = yield* WorkspaceFileSystem.WorkspaceFileSystem,
          fs = yield* FileSystem.FileSystem,
          path = yield* Path.Path;
        const cwd = yield* makeTempDir,
          outside = yield* makeTempDir;
        const absolute = yield* api
          .writeFile({ cwd, relativePath: path.join(outside, "main.tex"), contents: "C" })
          .pipe(Effect.result);
        expect(absolute._tag).toBe("Failure");
        const escaping = yield* api
          .writeFile({ cwd, relativePath: "../escape.tex", contents: "C" })
          .pipe(Effect.result);
        expect(escaping._tag).toBe("Failure");
        expect(yield* fs.exists(path.join(outside, "main.tex"))).toBe(false);
      }),
    );
  });

  describe("renameFile", () => {
    it.effect.each(
      (["root", "parent"] as const).map((aliasKind) => ({
        caseTitle: `serializes saves and renames through a ${aliasKind} alias`,
        aliasKind,
      })),
    )("$caseTitle", ({ aliasKind }) =>
      Effect.gen(function* () {
        if ((yield* HostProcess.Platform) === "win32") return;
        const api = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const temporaryRoot = yield* makeTempDir;
        const cwd = yield* fileSystem.realPath(temporaryRoot);
        const actualRoot = path.join(cwd, "actual");
        const aliasRoot = path.join(cwd, "alias");
        yield* fileSystem.makeDirectory(actualRoot);
        yield* fileSystem.symlink(actualRoot, aliasRoot);

        for (let round = 0; round < 3; round += 1) {
          const relativePath = `${round}.md`;
          const destinationRelativePath = `${round}-renamed.md`;
          const baseline = yield* api.writeFile({
            cwd: actualRoot,
            relativePath,
            contents: "before",
          });
          const [edit, rename] = yield* Effect.all(
            [
              api
                .writeFile({
                  cwd: actualRoot,
                  relativePath,
                  contents: "edited 😀",
                  expectedRevision: baseline.revision,
                })
                .pipe(Effect.result),
              api
                .renameFile({
                  cwd: aliasKind === "root" ? aliasRoot : cwd,
                  relativePath: aliasKind === "root" ? relativePath : `alias/${relativePath}`,
                  destinationRelativePath:
                    aliasKind === "root"
                      ? destinationRelativePath
                      : `alias/${destinationRelativePath}`,
                  expectedRevision: baseline.revision,
                })
                .pipe(Effect.result),
            ],
            { concurrency: 2 },
          );

          expect([edit, rename].filter((result) => result._tag === "Success")).toHaveLength(1);
          if (edit._tag === "Success") {
            const saved = yield* api.readFile({ cwd: actualRoot, relativePath });
            expect(saved.contents).toBe("edited 😀");
            expect(saved.revision).toBe(edit.success.revision);
            expect(yield* fileSystem.exists(path.join(actualRoot, destinationRelativePath))).toBe(
              false,
            );
          } else {
            expect(rename._tag).toBe("Success");
            const moved = yield* api.readFile({
              cwd: actualRoot,
              relativePath: destinationRelativePath,
            });
            expect(moved.contents).toBe("before");
            expect(moved.revision).toBe(baseline.revision);
            expect(yield* fileSystem.exists(path.join(actualRoot, relativePath))).toBe(false);
          }
        }
      }),
    );

    it.effect("rejects a rename onto the same canonical file through an alias", () =>
      Effect.gen(function* () {
        if ((yield* HostProcess.Platform) === "win32") return;
        const api = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        yield* writeTextFile(cwd, "actual/source.md", "unchanged");
        yield* fileSystem.symlink(path.join(cwd, "actual"), path.join(cwd, "alias"));
        const baseline = yield* api.readFile({ cwd, relativePath: "actual/source.md" });
        const error = yield* api
          .renameFile({
            cwd,
            relativePath: "actual/source.md",
            destinationRelativePath: "alias/source.md",
            expectedRevision: baseline.revision,
          })
          .pipe(Effect.flip);
        expect(error).toBeInstanceOf(WorkspaceFileSystem.WorkspaceFileExistsError);
        expect((yield* api.readFile({ cwd, relativePath: "actual/source.md" })).contents).toBe(
          "unchanged",
        );
      }),
    );

    it.effect("renames only the expected revision and never replaces a destination", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        yield* writeTextFile(cwd, "notes/draft.md", "# Draft\n");
        const opened = yield* workspaceFileSystem.readFile({
          cwd,
          relativePath: "notes/draft.md",
        });

        const renamed = yield* workspaceFileSystem.renameFile({
          cwd,
          relativePath: "notes/draft.md",
          destinationRelativePath: "papers/final.md",
          expectedRevision: opened.revision,
        });
        expect(renamed).toEqual({
          relativePath: "notes/draft.md",
          destinationRelativePath: "papers/final.md",
          revision: opened.revision,
        });
        expect(yield* fileSystem.readFileString(path.join(cwd, "papers/final.md"))).toBe(
          "# Draft\n",
        );
        expect(
          yield* fileSystem.stat(path.join(cwd, "notes/draft.md")).pipe(
            Effect.as(true),
            Effect.orElseSucceed(() => false),
          ),
        ).toBe(false);

        yield* writeTextFile(cwd, "notes/second.md", "# Second\n");
        const second = yield* workspaceFileSystem.readFile({
          cwd,
          relativePath: "notes/second.md",
        });
        const collision = yield* workspaceFileSystem
          .renameFile({
            cwd,
            relativePath: "notes/second.md",
            destinationRelativePath: "papers/final.md",
            expectedRevision: second.revision,
          })
          .pipe(Effect.flip);
        expect(collision).toBeInstanceOf(WorkspaceFileSystem.WorkspaceFileExistsError);
        expect(yield* fileSystem.readFileString(path.join(cwd, "notes/second.md"))).toBe(
          "# Second\n",
        );
        expect(yield* fileSystem.readFileString(path.join(cwd, "papers/final.md"))).toBe(
          "# Draft\n",
        );
      }),
    );

    it.effect("refuses a rename after an external content change", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        yield* writeTextFile(cwd, "draft.md", "# One\n");
        const opened = yield* workspaceFileSystem.readFile({ cwd, relativePath: "draft.md" });
        yield* fileSystem.writeFileString(path.join(cwd, "draft.md"), "# Two\n");

        const error = yield* workspaceFileSystem
          .renameFile({
            cwd,
            relativePath: "draft.md",
            destinationRelativePath: "final.md",
            expectedRevision: opened.revision,
          })
          .pipe(Effect.flip);

        expect(error).toBeInstanceOf(WorkspaceFileSystem.WorkspaceFileRevisionConflictError);
        expect(yield* fileSystem.readFileString(path.join(cwd, "draft.md"))).toBe("# Two\n");
        expect(
          yield* fileSystem.stat(path.join(cwd, "final.md")).pipe(
            Effect.as(true),
            Effect.orElseSucceed(() => false),
          ),
        ).toBe(false);
      }),
    );

    it.effect("renames a file it cannot read whole without a revision, never replacing", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        const bytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0, 1, 2, 3]);
        yield* fileSystem.writeFile(path.join(cwd, "figure.pdf"), bytes);
        yield* writeTextFile(cwd, "taken.pdf", "keep");

        const refused = yield* workspaceFileSystem
          .renameFile({ cwd, relativePath: "figure.pdf", destinationRelativePath: "taken.pdf" })
          .pipe(Effect.flip);
        expect(refused).toBeInstanceOf(WorkspaceFileSystem.WorkspaceFileExistsError);
        expect(yield* fileSystem.readFileString(path.join(cwd, "taken.pdf"))).toBe("keep");

        const renamed = yield* workspaceFileSystem.renameFile({
          cwd,
          relativePath: "figure.pdf",
          destinationRelativePath: "figures/final.pdf",
        });
        expect(renamed.destinationRelativePath).toBe("figures/final.pdf");
        expect(renamed.revision).toMatch(/^sha256:/u);
        expect([...(yield* fileSystem.readFile(path.join(cwd, "figures/final.pdf")))]).toEqual([
          ...bytes,
        ]);
        expect(
          yield* fileSystem.stat(path.join(cwd, "figure.pdf")).pipe(
            Effect.as(true),
            Effect.orElseSucceed(() => false),
          ),
        ).toBe(false);
      }),
    );

    it.effect("renames a truncated text file without a revision, reporting its leading bytes", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        const contents = "x".repeat(1024 * 1024 + 4096);
        yield* writeTextFile(cwd, "big.log", contents);
        const opened = yield* workspaceFileSystem.readFile({ cwd, relativePath: "big.log" });
        expect(opened.truncated).toBe(true);

        const renamed = yield* workspaceFileSystem.renameFile({
          cwd,
          relativePath: "big.log",
          destinationRelativePath: "big-renamed.log",
        });
        const leading = new TextEncoder().encode(contents).subarray(0, 1024 * 1024);
        expect(renamed.revision).toBe(
          `sha256:${NodeCrypto.createHash("sha256").update(leading).digest("hex")}`,
        );
        expect(renamed.revision).toBe(opened.revision);
        expect(yield* fileSystem.readFileString(path.join(cwd, "big-renamed.log"))).toBe(contents);
      }),
    );

    it.effect("allows only one concurrent rename of the same source", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        yield* writeTextFile(cwd, "draft.md", "# Draft\n");
        const opened = yield* workspaceFileSystem.readFile({ cwd, relativePath: "draft.md" });

        const results = yield* Effect.all(
          [
            workspaceFileSystem
              .renameFile({
                cwd,
                relativePath: "draft.md",
                destinationRelativePath: "final-a.md",
                expectedRevision: opened.revision,
              })
              .pipe(Effect.result),
            workspaceFileSystem
              .renameFile({
                cwd,
                relativePath: "draft.md",
                destinationRelativePath: "final-b.md",
                expectedRevision: opened.revision,
              })
              .pipe(Effect.result),
          ],
          { concurrency: 2 },
        );

        expect(results.filter((result) => result._tag === "Success")).toHaveLength(1);
        const existingDestinations: string[] = [];
        for (const relativePath of ["final-a.md", "final-b.md"]) {
          const exists = yield* fileSystem.stat(path.join(cwd, relativePath)).pipe(
            Effect.as(true),
            Effect.orElseSucceed(() => false),
          );
          if (exists) existingDestinations.push(relativePath);
        }
        expect(existingDestinations).toHaveLength(1);
        expect(yield* fileSystem.readFileString(path.join(cwd, existingDestinations[0]!))).toBe(
          "# Draft\n",
        );
        expect(
          yield* fileSystem.stat(path.join(cwd, "draft.md")).pipe(
            Effect.as(true),
            Effect.orElseSucceed(() => false),
          ),
        ).toBe(false);
      }),
    );
    it.effect("removes the folders a move leaves empty when asked", () =>
      Effect.gen(function* () {
        const api = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        yield* writeTextFile(cwd, "thesis/chapters/introduction.tex", "intro");
        yield* writeTextFile(cwd, "thesis/main.tex", "main");

        const intro = yield* api.readFile({
          cwd,
          relativePath: "thesis/chapters/introduction.tex",
        });
        yield* api.renameFile({
          cwd,
          relativePath: "thesis/chapters/introduction.tex",
          destinationRelativePath: "spectral-gaps/chapters/introduction.tex",
          expectedRevision: intro.revision,
          removeEmptyFolders: true,
        });
        expect(yield* fileSystem.exists(path.join(cwd, "thesis/chapters"))).toBe(false);
        // Still holds main.tex.
        expect(yield* fileSystem.exists(path.join(cwd, "thesis"))).toBe(true);

        const main = yield* api.readFile({ cwd, relativePath: "thesis/main.tex" });
        yield* api.renameFile({
          cwd,
          relativePath: "thesis/main.tex",
          destinationRelativePath: "spectral-gaps/main.tex",
          expectedRevision: main.revision,
          removeEmptyFolders: true,
        });
        expect(yield* fileSystem.exists(path.join(cwd, "thesis"))).toBe(false);
        expect(yield* fileSystem.readFileString(path.join(cwd, "spectral-gaps/main.tex"))).toBe(
          "main",
        );
      }),
    );
  });
  describe("deleteFile", () => {
    it.effect("deletes only the revision the client read", () =>
      Effect.gen(function* () {
        const api = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        yield* writeTextFile(cwd, "notes/draft.tex", "first");
        const opened = yield* api.readFile({ cwd, relativePath: "notes/draft.tex" });
        yield* writeTextFile(cwd, "notes/draft.tex", "edited elsewhere");

        const error = yield* api
          .deleteFile({ cwd, relativePath: "notes/draft.tex", expectedRevision: opened.revision })
          .pipe(Effect.flip);
        expect(error).toBeInstanceOf(WorkspaceFileSystem.WorkspaceFileRevisionConflictError);
        expect(yield* fileSystem.readFileString(path.join(cwd, "notes/draft.tex"))).toBe(
          "edited elsewhere",
        );

        const current = yield* api.readFile({ cwd, relativePath: "notes/draft.tex" });
        const deleted = yield* api.deleteFile({
          cwd,
          relativePath: "notes/draft.tex",
          expectedRevision: current.revision,
        });
        expect(deleted).toEqual({ relativePath: "notes/draft.tex" });
        expect(yield* fileSystem.exists(path.join(cwd, "notes/draft.tex"))).toBe(false);
        // Folders stay unless asked for.
        expect(yield* fileSystem.exists(path.join(cwd, "notes"))).toBe(true);
      }),
    );

    it.effect("removes the folders a file leaves empty, never the root or a folder in use", () =>
      Effect.gen(function* () {
        const api = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        yield* writeTextFile(cwd, "thesis/chapters/introduction.tex", "intro");
        yield* writeTextFile(cwd, "thesis/main.tex", "main");
        yield* writeTextFile(cwd, "only/deep/file.tex", "alone");

        const intro = yield* api.readFile({
          cwd,
          relativePath: "thesis/chapters/introduction.tex",
        });
        yield* api.deleteFile({
          cwd,
          relativePath: "thesis/chapters/introduction.tex",
          expectedRevision: intro.revision,
          removeEmptyFolders: true,
        });
        expect(yield* fileSystem.exists(path.join(cwd, "thesis/chapters"))).toBe(false);
        expect(yield* fileSystem.readFileString(path.join(cwd, "thesis/main.tex"))).toBe("main");

        const alone = yield* api.readFile({ cwd, relativePath: "only/deep/file.tex" });
        yield* api.deleteFile({
          cwd,
          relativePath: "only/deep/file.tex",
          expectedRevision: alone.revision,
          removeEmptyFolders: true,
        });
        expect(yield* fileSystem.exists(path.join(cwd, "only"))).toBe(false);
        expect(yield* fileSystem.exists(cwd)).toBe(true);
      }),
    );

    it.effect("refuses a folder or a link", () =>
      Effect.gen(function* () {
        if ((yield* HostProcess.Platform) === "win32") return;
        const api = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        yield* writeTextFile(cwd, "target.tex", "kept");
        const target = yield* api.readFile({ cwd, relativePath: "target.tex" });
        yield* fileSystem.symlink(path.join(cwd, "target.tex"), path.join(cwd, "link.tex"));

        const viaLink = yield* api
          .deleteFile({ cwd, relativePath: "link.tex", expectedRevision: target.revision })
          .pipe(Effect.result);
        expect(viaLink._tag).toBe("Failure");
        expect(yield* fileSystem.readFileString(path.join(cwd, "target.tex"))).toBe("kept");

        yield* fileSystem.makeDirectory(path.join(cwd, "folder"));
        const folder = yield* api
          .deleteFile({ cwd, relativePath: "folder", expectedRevision: target.revision })
          .pipe(Effect.result);
        expect(folder._tag).toBe("Failure");
        expect(yield* fileSystem.exists(path.join(cwd, "folder"))).toBe(true);
      }),
    );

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

    it.effect("invalidates workspace entry search cache after writes", () =>
      Effect.gen(function* () {
        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const cwd = yield* makeTempDir;
        yield* writeTextFile(cwd, "src/existing.ts", "export {};\n");

        const beforeWrite = yield* workspaceEntries.list({ cwd });
        expect(beforeWrite.entries.some((entry) => entry.path === "plans/effect-rpc.md")).toBe(
          false,
        );

        yield* workspaceFileSystem.writeFile({
          cwd,
          relativePath: "plans/effect-rpc.md",
          contents: "# Plan\n",
        });

        const afterWrite = yield* workspaceEntries.list({ cwd });
        expect(afterWrite.entries).toEqual(
          expect.arrayContaining([expect.objectContaining({ path: "plans/effect-rpc.md" })]),
        );
        expect(afterWrite.truncated).toBe(false);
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

    // On Windows `\` is a separator, so the name cannot exist there.
    it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
      "keeps a backslash in a file name as part of the name",
      () =>
        Effect.gen(function* () {
          const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
          const fileSystem = yield* FileSystem.FileSystem;
          const cwd = yield* makeTempDir;
          yield* writeTextFile(cwd, "a\\b.md", "old\n");

          yield* workspaceFileSystem.writeFile({ cwd, relativePath: "a\\b.md", contents: "new\n" });

          expect(
            (yield* workspaceFileSystem.readFile({ cwd, relativePath: "a\\b.md" })).contents,
          ).toBe("new\n");
          expect(yield* fileSystem.readDirectory(cwd)).toEqual(["a\\b.md"]);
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

    it.effect.skipIf(!symlinksSupported)(
      "refuses writes through a git config that links to a file outside git's folders",
      () =>
        Effect.gen(function* () {
          const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const cwd = yield* makeTempDir;
          yield* writeTextFile(cwd, "shared/config", "[core]\n");
          yield* fileSystem.makeDirectory(path.join(cwd, ".git"));
          yield* fileSystem.symlink("../shared/config", path.join(cwd, ".git/config"));

          const error = yield* workspaceFileSystem
            .writeFile({ cwd, relativePath: ".git/config", contents: "[core]\n\tfsmonitor = x\n" })
            .pipe(Effect.flip);

          expect(error).toBeInstanceOf(WorkspaceFileSystem.WorkspaceFilePathEscapeError);
          expect(yield* fileSystem.readFileString(path.join(cwd, "shared/config"))).toBe(
            "[core]\n",
          );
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
