// oxlint-disable effecttsgo/node-builtin-import -- status reads are observed through a spy on native open.
import * as NodeFSP from "node:fs/promises";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type PodcastJobState,
  type ProjectPodcastJobInput,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as Clock from "effect/Clock";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { readPodcastRecording } from "@t3tools/shared/podcastRecording";
import { vi } from "vite-plus/test";

import * as ServerConfig from "../../config.ts";
import { McpInvocationContext } from "../../mcp/McpInvocationContext.ts";
import {
  ScientPodcastsToolkit,
  ScientPodcastsToolkitHandlersLive,
} from "../../mcp/toolkits/podcasts/tools.ts";
import { ProjectStoreV2, type ProjectRow } from "../../orchestration-v2/ProjectStore.ts";
import { ProviderInstanceRegistry } from "../../provider/ProviderInstanceRegistry.ts";
import type { ScientProviderInstance } from "../../provider/ScientProviderInstance.ts";
import { CloudEngines } from "../../transcription/CloudEngines.ts";
import * as VcsDriverRegistry from "../../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../../vcs/VcsProcess.ts";
import * as WorkspaceEntries from "../../workspace/WorkspaceEntries.ts";
import * as WorkspaceFileSystem from "../../workspace/WorkspaceFileSystem.ts";
import * as WorkspacePaths from "../../workspace/WorkspacePaths.ts";
import { AgentInvocationContext } from "../operations/AgentInvocationContext.ts";
import {
  WorkspaceAuthorityScopeRevision,
  WorkspaceBindingRecordV1,
} from "../projectScope/WorkspaceBinding.ts";
import { WorkspaceBindingResolver } from "../projectScope/WorkspaceBindingResolver.ts";
import { layerKnownWorkspacesAllowAll } from "../workspace/knownWorkspaces.testkit.ts";
import { PodcastJobs, layer as podcastJobsLayer } from "./PodcastJobs.ts";
import { PodcastMedia } from "./PodcastMedia.ts";
import { revisionForBytes } from "../workspace/WorkspaceFileMutations.ts";
import { saveWorkspacePodcast } from "./saveWorkspacePodcast.ts";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFSP>();
  return { ...actual, open: vi.fn(actual.open) };
});

const WorkspaceEntriesLayer = WorkspaceEntries.layer.pipe(Layer.provide(WorkspacePaths.layer));
const TestLayer = Layer.empty.pipe(
  Layer.provideMerge(
    WorkspaceFileSystem.layer.pipe(
      Layer.provide(layerKnownWorkspacesAllowAll),
      Layer.provide(WorkspacePaths.layer),
      Layer.provide(WorkspaceEntriesLayer),
    ),
  ),
  Layer.provideMerge(WorkspaceEntriesLayer),
  Layer.provideMerge(WorkspacePaths.layer),
  Layer.provideMerge(VcsDriverRegistry.layer.pipe(Layer.provide(VcsProcess.layer))),
  Layer.provideMerge(
    ServerConfig.ServerConfig.layerTest(process.cwd(), { prefix: "scient-podcast-jobs-test-" }),
  ),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const transcriptFor = (text: string) => `---\npodcast: 1\n---\n\n# Script\n\n${text}`;
const decodeBinding = Schema.decodeEffect(WorkspaceBindingRecordV1);
const spoken = "Script for this recording.";

const podcastFixture = Effect.fn("podcastFixture")(function* (
  options: {
    readonly instances?: ReadonlyArray<ScientProviderInstance>;
    readonly audio?: Uint8Array;
    /** Narration ignores interruption, as a provider call that cannot be aborted. */
    readonly stubborn?: boolean;
  } = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const files = yield* WorkspaceFileSystem.WorkspaceFileSystem;
  const config = yield* ServerConfig.ServerConfig;
  const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "scient-podcast-jobs-" });
  const audio = options.audio ?? new TextEncoder().encode("synthetic test MP3");
  const instances = options.instances ?? [];
  const projectId = ProjectId.make("test-podcast-project");
  const command = {
    action: "start",
    projectId,
    stem: "test-podcast",
    transcript: transcriptFor(spoken),
    narrator: { provider: "openai", engineId: "test", language: "en", dual: false },
  } satisfies ProjectPodcastJobInput;
  // Each spoken text waits for its own release, so tests decide when narration finishes.
  const gates = new Map<
    string,
    { readonly entered: Deferred.Deferred<void>; readonly release: Deferred.Deferred<void> }
  >();
  const gate = (text: string) => {
    const existing = gates.get(text);
    if (existing) return existing;
    const created = { entered: Deferred.makeUnsafe<void>(), release: Deferred.makeUnsafe<void>() };
    gates.set(text, created);
    return created;
  };
  const passages: Array<Parameters<NonNullable<CloudEngines["Service"]["narrate"]>>[0]> = [];
  const agents: Array<Parameters<NonNullable<CloudEngines["Service"]["narrate"]>>[1]> = [];
  /** The logged-accounts set each passage shared. */
  const loggedAccounts: Array<Set<string> | undefined> = [];
  type Hold = {
    readonly matches: (name: string, text: string) => boolean;
    readonly entered: Deferred.Deferred<void>;
    readonly release: Deferred.Deferred<void>;
    /** The held write then fails, as a full disk would. */
    readonly fail: boolean;
  };
  const holds: Hold[] = [];
  /** Holds the next matching write (a project file by path, a job record as `record.json`). */
  const holdWrite = (matches: Hold["matches"], { fail = false } = {}) => {
    const hold = {
      matches,
      entered: Deferred.makeUnsafe<void>(),
      release: Deferred.makeUnsafe<void>(),
      fail,
    };
    holds.push(hold);
    return hold;
  };
  const held = (name: string, text: string) =>
    Effect.suspend(() => {
      const index = holds.findIndex((hold) => hold.matches(name, text));
      if (index < 0) return Effect.succeed(false);
      const [hold] = holds.splice(index, 1);
      return Deferred.succeed(hold!.entered, undefined).pipe(
        Effect.andThen(Deferred.await(hold!.release)),
        Effect.as(hold!.fail),
      );
    });
  const heldWorkspaceWrite = (input: {
    readonly relativePath: string;
    readonly bytes: Uint8Array;
  }) => held(input.relativePath, new TextDecoder().decode(input.bytes));
  const storageRoot = path.join(config.stateDir, "podcasts");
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
          narrate: (input, agent, use) => {
            const call = Effect.gen(function* () {
              passages.push(input);
              agents.push(agent);
              loggedAccounts.push(use?.loggedAccounts);
              const { entered, release } = gate(input.text);
              yield* Deferred.succeed(entered, undefined);
              yield* Deferred.await(release);
              return { audio };
            });
            return options.stubborn ? Effect.uninterruptible(call) : call;
          },
        }),
        Layer.succeed(PodcastMedia, {
          encode: (source) => source(() => Effect.void).pipe(Effect.as(audio)),
        }),
        Layer.succeed(WorkspaceFileSystem.WorkspaceFileSystem, {
          ...files,
          writeBinaryFile: (input) =>
            heldWorkspaceWrite(input).pipe(Effect.andThen(files.writeBinaryFile(input))),
          createBinaryFile: (input) =>
            heldWorkspaceWrite(input).pipe(Effect.andThen(files.createBinaryFile(input))),
        }),
        // A private write starts by preparing the state folder, then renames its file into place.
        Layer.succeed(FileSystem.FileSystem, {
          ...fs,
          makeDirectory: (directory, options) =>
            directory === config.stateDir
              ? held("private-write", "").pipe(Effect.andThen(fs.makeDirectory(directory, options)))
              : fs.makeDirectory(directory, options),
          remove: (target, options) =>
            held(`remove:${target}`, "").pipe(Effect.andThen(fs.remove(target, options))),
          readFileString: (file, encoding) =>
            path.basename(file) === "record.json"
              ? held("read:record.json", "").pipe(Effect.andThen(fs.readFileString(file, encoding)))
              : fs.readFileString(file, encoding),
          rename: (from, to) =>
            path.basename(to) === "record.json"
              ? fs.readFileString(from).pipe(
                  Effect.flatMap((text) => held("record.json", text)),
                  Effect.flatMap((fail) => (fail ? fs.remove(from) : Effect.void)),
                  Effect.andThen(fs.rename(from, to)),
                )
              : fs.rename(from, to),
        }),
      ),
    ),
  );
  const open = Effect.fn("openPodcastJobs")(function* () {
    const scope = yield* Scope.fork(yield* Scope.Scope);
    const context = yield* Layer.buildWithScope(jobLayer, scope);
    const jobs = Context.get(context, PodcastJobs);
    const events = yield* jobs
      .subscribe({ projectId })
      .pipe(Effect.provideService(Scope.Scope, scope));
    /** The next published state of this phase for the episode. */
    const until = (phase: PodcastJobState["phase"], stem: string = command.stem) =>
      events.pipe(
        Stream.filter(
          (event) => event.type === "job" && event.stem === stem && event.state.phase === phase,
        ),
        Stream.runHead,
        Effect.map((event) => {
          const found = Option.getOrThrow(event);
          if (found.type !== "job") throw new Error("Expected a job event.");
          return found.state;
        }),
      );
    return { jobs, until, close: Scope.close(scope, Exit.void) };
  });
  return {
    open,
    gate,
    holdWrite,
    /** Where this job's narrated audio waits, if it does. */
    stagedPath: (jobId: string | undefined) =>
      fs.readDirectory(storageRoot, { recursive: true }).pipe(
        Effect.orElseSucceed((): string[] => []),
        Effect.map((names) => names.find((name) => name.endsWith(`${jobId}.mp3`))),
        Effect.map((name) => (name === undefined ? undefined : path.join(storageRoot, name))),
      ),
    storageRoot,
    command,
    cwd,
    projectId,
    fs,
    audio,
    transcriptPath: path.join(cwd, "Podcasts", `${command.stem}.md`),
    audioPath: path.join(cwd, "Podcasts", `${command.stem}.mp3`),
    calls: () => passages.length,
    passages,
    agents,
    loggedAccounts,
  };
});

function audioFrames(bytes: Uint8Array) {
  return Uint8Array.from(bytes.subarray(readPodcastRecording(bytes)?.audioOffset ?? 0));
}

it.layer(TestLayer, { excludeTestServices: true })("PodcastJobs", (it) => {
  it.effect("publishes desktop audio beside its script without invoking server narration", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const test = yield* podcastFixture();
      const project = yield* test.open();
      const publish = {
        ...test.command,
        action: "publish-local",
        narrator: {
          provider: "desktop",
          engineId: "chatterbox",
          language: "he",
          dual: false,
          voices: ["first"],
        },
        audio: test.audio,
      } satisfies ProjectPodcastJobInput;
      expect(yield* project.jobs.execute(publish).pipe(Effect.flip)).toMatchObject({
        detail: expect.stringContaining("changed or moved"),
      });
      expect(yield* test.fs.exists(test.transcriptPath)).toBe(false);
      expect(yield* test.fs.exists(test.audioPath)).toBe(false);
      yield* test.fs.makeDirectory(path.dirname(test.transcriptPath));
      yield* test.fs.writeFileString(test.transcriptPath, "A different transcript.");
      expect(yield* project.jobs.execute(publish).pipe(Effect.flip)).toMatchObject({
        detail: expect.stringContaining("changed or moved"),
      });
      expect(yield* test.fs.readFileString(test.transcriptPath)).toBe("A different transcript.");
      yield* test.fs.writeFileString(test.transcriptPath, test.command.transcript);
      const upload = {
        action: "upload-local",
        projectId: publish.projectId,
        stem: publish.stem,
        uploadId: "00000000-0000-4000-8000-000000000001",
      } as const;
      const finish = {
        ...upload,
        action: "publish-upload",
        transcript: publish.transcript,
        narrator: publish.narrator,
        size: test.audio.length,
      } as const;
      yield* project.jobs.execute({ ...upload, offset: 0, chunk: test.audio.subarray(0, 4) });
      expect(
        yield* project.jobs
          .execute({ ...upload, offset: 5, chunk: test.audio.subarray(4) })
          .pipe(Effect.flip),
      ).toMatchObject({ detail: expect.stringContaining("sequence") });
      expect(yield* project.jobs.execute(finish).pipe(Effect.flip)).toMatchObject({
        detail: expect.stringContaining("incomplete"),
      });
      yield* project.jobs.execute({ ...upload, offset: 4, chunk: test.audio.subarray(4) });
      const started = yield* project.jobs.execute(finish);
      expect(yield* project.until("ready")).toMatchObject({ jobId: started?.jobId });
      expect(yield* test.fs.readFileString(test.transcriptPath)).toBe(test.command.transcript);
      const recorded = yield* test.fs.readFile(test.audioPath);
      expect(audioFrames(recorded)).toEqual(test.audio);
      expect(readPodcastRecording(recorded)?.recording).toEqual({
        engine: "chatterbox",
        model: "chatterbox-multilingual",
        voices: ["first"],
      });
      expect(test.calls()).toBe(0);
      expect(yield* test.stagedPath(started?.jobId)).toBeUndefined();
    }),
  );

  it.effect("keeps staged desktop audio recoverable when the script moves during publication", () =>
    Effect.gen(function* () {
      const test = yield* podcastFixture();
      const { jobs, until } = yield* test.open();
      const episode = yield* jobs.create(
        { projectId: test.projectId },
        { title: "Moved while saving", script: "The original script." },
      );
      const path = yield* Path.Path;
      const scriptPath = path.join(test.cwd, episode.scriptPath);
      const movedPath = scriptPath + ".moved";
      const stem = episode.scriptPath.slice("Podcasts/".length, -3);
      const target = { projectId: test.projectId, stem, versionId: episode.scriptVersionId! };
      const transcript = yield* test.fs.readFileString(scriptPath);
      const publish = {
        ...target,
        action: "publish-local",
        transcript,
        narrator: {
          provider: "desktop",
          engineId: "chatterbox",
          language: "en",
          dual: false,
          voices: ["first"],
        },
        audio: test.audio,
      } satisfies ProjectPodcastJobInput;
      const audioWrite = test.holdWrite((file) => file === `Podcasts/${stem}.mp3`);
      const started = yield* jobs.execute(publish);
      yield* Deferred.await(audioWrite.entered);
      const items = [{ from: episode.scriptPath, to: "Podcasts/Renamed.md" }];
      const move = () => jobs.guardEpisodeMove(test.cwd, items, Effect.succeed("moved"));
      expect(yield* move().pipe(Effect.flip)).toMatchObject({
        message: expect.stringContaining("saving to finish"),
      });
      // An external rename can still race the write; it must never recreate the old script.
      yield* test.fs.rename(scriptPath, movedPath);
      yield* Deferred.succeed(audioWrite.release, undefined);
      expect(yield* until("failed", stem)).toMatchObject({ audioStaged: true });
      expect(yield* test.fs.exists(scriptPath)).toBe(false);
      expect(yield* test.fs.readFileString(movedPath)).toBe(transcript);
      const retry = { ...target, action: "start", transcript } as const;
      expect(yield* jobs.execute(retry).pipe(Effect.flip)).toMatchObject({
        detail: expect.stringContaining("changed or moved"),
      });
      expect(yield* test.fs.exists(scriptPath)).toBe(false);
      const stagePath = yield* test.stagedPath(started?.jobId);
      expect(stagePath).toBeDefined();
      const stagedBytes = yield* test.fs.readFile(stagePath!);

      yield* test.fs.rename(movedPath, scriptPath);
      const audioPath = path.join(test.cwd, "Podcasts", stem + ".mp3");
      yield* test.fs.remove(audioPath);
      expect(yield* move().pipe(Effect.flip)).toMatchObject({
        message: expect.stringContaining("staged podcast audio"),
      });
      expect(yield* jobs.execute(retry)).toMatchObject({ jobId: started?.jobId });
      yield* until("ready", stem);
      expect(yield* test.fs.readFile(audioPath)).toEqual(stagedBytes);
      expect(audioFrames(stagedBytes)).toEqual(test.audio);
      expect(yield* test.fs.readFileString(scriptPath)).toBe(transcript);
      expect(yield* move().pipe(Effect.flip)).toMatchObject({
        message: expect.stringContaining("finished saving"),
      });
      expect(
        yield* jobs.guardEpisodeMove(
          test.cwd,
          [...items, { from: `Podcasts/${stem}.mp3`, to: "Podcasts/Renamed.mp3" }],
          Effect.gen(function* () {
            yield* test.fs.rename(scriptPath, path.join(test.cwd, "Podcasts", "Renamed.md"));
            yield* test.fs.rename(audioPath, path.join(test.cwd, "Podcasts", "Renamed.mp3"));
          }),
        ),
      ).toBeUndefined();
      expect(yield* test.fs.exists(stagePath!)).toBe(false);
      const renamed = yield* test.fs.readFile(path.join(test.cwd, "Podcasts", "Renamed.mp3"));
      expect(renamed).toEqual(stagedBytes);
      expect(readPodcastRecording(renamed)?.recording).toMatchObject({
        engine: "chatterbox",
        voices: ["first"],
      });
      expect(test.calls()).toBe(0);
    }),
  );

  it.effect("shares one job, observes a server restart and publishes its script again", () =>
    Effect.gen(function* () {
      const test = yield* podcastFixture();
      const narration = test.gate(spoken);
      const first = yield* test.open();
      const start = yield* first.jobs.execute(test.command);
      yield* Deferred.await(narration.entered);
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
      const status = { ...test.command, action: "status" } as const;
      expect(yield* restarted.jobs.execute(status)).toMatchObject({
        phase: "interrupted",
        jobId: start?.jobId,
      });
      const retry = yield* restarted.jobs.execute(test.command);
      expect(retry?.jobId).not.toBe(start?.jobId);
      yield* Deferred.succeed(narration.release, undefined);
      expect(yield* restarted.until("ready")).toMatchObject({ jobId: retry?.jobId });
      expect(yield* restarted.jobs.execute(status)).toMatchObject({
        phase: "ready",
        jobId: retry?.jobId,
      });
      expect(audioFrames(yield* test.fs.readFile(test.audioPath))).toEqual(test.audio);
      yield* restarted.close;

      const observer = yield* test.open();
      expect(yield* observer.jobs.execute(status)).toMatchObject({
        phase: "ready",
        jobId: retry?.jobId,
      });
      expect(yield* observer.jobs.execute({ ...status, action: "cancel" })).toMatchObject({
        phase: "ready",
        jobId: retry?.jobId,
      });
      yield* test.fs.remove(test.transcriptPath);
      const { narrator: _, ...publishOnly } = test.command;
      expect(yield* observer.jobs.execute(publishOnly)).toMatchObject({
        phase: "ready",
        jobId: retry?.jobId,
      });
      expect(yield* test.fs.readFileString(test.transcriptPath)).toBe(test.command.transcript);
      expect(test.calls()).toBe(2);
      yield* test.fs.writeFileString(test.audioPath, "unrelated audio");
      expect(yield* observer.jobs.execute(status)).toMatchObject({
        phase: "interrupted",
        jobId: retry?.jobId,
      });
    }),
  );

  it.effect(
    "publishes staged audio without asking for a narrator and clears leftover staged files",
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const test = yield* podcastFixture();
        const narration = test.gate("Staged first.");
        const first = yield* test.open();
        const project = { projectId: test.projectId };
        const episode = yield* first.jobs.create(project, {
          title: "Staged",
          script: "Staged first.",
        });
        const stem = episode.scriptPath.slice("Podcasts/".length, -3);
        const audioPath = path.join(test.cwd, "Podcasts", `${stem}.mp3`);
        const actor = {
          threadId: ThreadId.make("podcast-agent"),
          projectId: test.projectId,
          unattended: false,
          scheduledTaskId: "podcast-task",
        };
        const started = yield* first.jobs.startSaved(
          project,
          { ...episode, provider: "openai", engineId: "test" },
          actor,
        );
        yield* Deferred.await(narration.entered);
        yield* test.fs.writeFileString(audioPath, "preexisting MP3 bytes");
        yield* Deferred.succeed(narration.release, undefined);
        yield* first.until("failed", stem);
        expect(yield* test.fs.readFileString(audioPath)).toBe("preexisting MP3 bytes");
        yield* first.close;
        const staged = yield* test.stagedPath(started?.jobId);
        expect(staged).toBeDefined();
        // A crash while a newer job replaced this record can leave another job's audio.
        const orphan = path.join(path.dirname(staged!), "abandoned-job.mp3");
        yield* test.fs.writeFileString(orphan, "audio of a superseded job");

        // A different narrator was requested, but the already-staged audio must be reused.
        const second = yield* test.open();
        yield* test.fs.remove(audioPath);
        const retry = yield* second.jobs.startSaved(
          project,
          { ...episode, provider: "xai", engineId: "other-account" },
          actor,
        );
        expect(retry).toMatchObject({ jobId: started?.jobId, audioStaged: true });
        expect(yield* test.fs.exists(orphan)).toBe(false);
        yield* second.until("ready", stem);
        expect(test.calls()).toBe(1);
        const recorded = yield* test.fs.readFile(audioPath);
        expect(audioFrames(recorded)).toEqual(test.audio);
        expect(readPodcastRecording(recorded)?.recording).toEqual({
          engine: "openai",
          model: "gpt-realtime-2.1-mini",
          voices: ["marin"],
        });

        // Audio a crash left after the files were published goes once status confirms them.
        yield* test.fs.writeFile(staged!, recorded);
        expect(yield* second.jobs.savedJob(project, "status", episode)).toMatchObject({
          phase: "ready",
        });
        expect(yield* test.fs.exists(staged!)).toBe(false);
      }),
  );

  it.effect("deletes the staged audio of a recording a new job supersedes", () =>
    Effect.gen(function* () {
      const test = yield* podcastFixture();
      const narration = test.gate(spoken);
      const { jobs, until } = yield* test.open();
      const first = yield* jobs.execute(test.command);
      yield* Deferred.await(narration.entered);
      yield* test.fs.writeFileString(test.audioPath, "preexisting MP3 bytes");
      yield* Deferred.succeed(narration.release, undefined);
      yield* until("failed");
      const staged = yield* test.stagedPath(first?.jobId);
      expect(staged).toBeDefined();
      // Narrated audio never waits inside the project, where a linked folder could redirect it.
      expect(staged!.startsWith(yield* test.fs.realPath(test.cwd))).toBe(false);

      yield* test.fs.remove(test.audioPath);
      yield* test.fs.remove(test.transcriptPath);
      const revised = yield* jobs.execute({
        ...test.command,
        transcript: transcriptFor("A revised recording."),
      });
      expect(revised?.jobId).not.toBe(first?.jobId);
      expect(yield* test.fs.exists(staged!)).toBe(false);
    }),
  );

  it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "keeps job records and staged audio owner-only and out of the project",
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const test = yield* podcastFixture();
        const narration = test.gate(spoken);
        const { jobs, until } = yield* test.open();
        const started = yield* jobs.execute(test.command);
        yield* Deferred.await(narration.entered);
        yield* test.fs.writeFileString(test.audioPath, "preexisting MP3 bytes");
        yield* Deferred.succeed(narration.release, undefined);
        yield* until("failed");
        const staged = yield* test.stagedPath(started?.jobId);
        const episode = path.dirname(staged!);
        const mode = (file: string) =>
          test.fs.stat(file).pipe(Effect.map((info) => info.mode & 0o777));
        expect(yield* mode(staged!)).toBe(0o600);
        expect(yield* mode(path.join(episode, "record.json"))).toBe(0o600);
        for (const directory of [episode, path.dirname(episode), test.storageRoot])
          expect(yield* mode(directory)).toBe(0o700);
        expect(yield* test.fs.exists(path.join(test.cwd, ".scient"))).toBe(false);
      }),
  );

  it.effect("trusts a published MP3 by its file identity and reads it once that changes", () =>
    Effect.gen(function* () {
      const test = yield* podcastFixture();
      const { jobs, until } = yield* test.open();
      const started = yield* jobs.execute(test.command);
      yield* Deferred.succeed(test.gate(spoken).release, undefined);
      yield* until("ready");
      const recorded = yield* test.fs.readFile(test.audioPath);
      expect(audioFrames(recorded)).toEqual(test.audio);
      // Check cleanup before status gets a chance to clear a leftover staged copy.
      expect(yield* test.stagedPath(started?.jobId)).toBeUndefined();

      const status = { ...test.command, action: "status" } as const;
      const realAudioPath = yield* test.fs.realPath(test.audioPath);
      const opened = vi.mocked(NodeFSP.open);
      const reads = () => opened.mock.calls.filter(([file]) => file === realAudioPath).length;

      const before = reads();
      expect(yield* jobs.execute(status)).toMatchObject({ phase: "ready" });
      expect(reads()).toBe(before);

      // Same length and modification time: only the change time tells the bytes changed.
      // Whole seconds survive the round trip through utimes and stat exactly.
      const wholeSecond = 1_700_000_000;
      const touch = test.fs.utimes(test.audioPath, wholeSecond, wholeSecond);
      yield* touch;
      expect(yield* jobs.execute(status)).toMatchObject({ phase: "ready" });
      yield* test.fs.writeFile(test.audioPath, new Uint8Array(recorded.byteLength).fill(1));
      yield* touch;
      expect(yield* jobs.execute(status)).toMatchObject({ phase: "interrupted" });

      // The recording's bytes back under a new identity are read once, then trusted again.
      yield* test.fs.writeFile(test.audioPath, recorded);
      const rehashed = reads();
      expect(yield* jobs.execute(status)).toMatchObject({ phase: "ready" });
      expect(reads()).toBe(rehashed + 1);
      expect(yield* jobs.execute(status)).toMatchObject({ phase: "ready" });
      expect(reads()).toBe(rehashed + 1);
    }),
  );

  it.effect("narrates on different engines at once and queues work for a busy engine", () =>
    Effect.gen(function* () {
      const test = yield* podcastFixture();
      const { jobs, until } = yield* test.open();
      const episode = (stem: string, text: string, engineId: string) => ({
        ...test.command,
        stem,
        transcript: transcriptFor(text),
        narrator: { ...test.command.narrator, engineId },
      });
      const first = episode("first-on-one", "First on engine one.", "one");
      const other = episode("only-on-two", "Only on engine two.", "two");
      const second = episode("second-on-one", "Second on engine one.", "one");

      yield* jobs.execute(first);
      yield* Deferred.await(test.gate("First on engine one.").entered);
      yield* jobs.execute(other);
      yield* Deferred.await(test.gate("Only on engine two.").entered);
      yield* jobs.execute(second);
      expect(yield* jobs.execute({ ...second, action: "status" })).toMatchObject({
        phase: "queued",
      });
      expect(test.passages.map(({ text }) => text)).toEqual([
        "First on engine one.",
        "Only on engine two.",
      ]);

      yield* Deferred.succeed(test.gate("First on engine one.").release, undefined);
      yield* Deferred.await(test.gate("Second on engine one.").entered);
      yield* Deferred.succeed(test.gate("Second on engine one.").release, undefined);
      yield* until("ready", second.stem);
    }),
  );

  it.effect("stops a job at once while its provider call finishes, and keeps it stopped", () =>
    Effect.gen(function* () {
      const test = yield* podcastFixture({ stubborn: true });
      const narration = test.gate(spoken);
      const first = yield* test.open();
      yield* first.jobs.execute(test.command);
      yield* Deferred.await(narration.entered);
      const status = { ...test.command, action: "status" } as const;
      expect(yield* first.jobs.execute({ ...status, action: "cancel" })).toMatchObject({
        phase: "stopped",
      });
      expect(yield* first.jobs.execute(status)).toMatchObject({ phase: "stopped" });
      yield* Deferred.succeed(narration.release, undefined);
      yield* first.close;
      expect(yield* test.fs.exists(test.audioPath)).toBe(false);

      const second = yield* test.open();
      expect(yield* second.jobs.execute(status)).toMatchObject({ phase: "stopped" });
      expect(yield* test.fs.readFileString(test.transcriptPath)).toBe(test.command.transcript);
    }),
  );

  it.effect("cancels only after a job's saved transition, and stays stopped", () =>
    Effect.gen(function* () {
      const test = yield* podcastFixture();
      const narrating = test.holdWrite(
        (name, text) => name === "record.json" && text.includes('"phase":"narrating"'),
      );
      const first = yield* test.open();
      yield* first.jobs.execute(test.command);
      yield* Deferred.await(narrating.entered);
      const nextWrite = test.holdWrite((name) => name === "private-write");
      // The mocked project lookup is synchronous. Run to the episode lock or the held write.
      const cancel = yield* Effect.forkChild(
        first.jobs.execute({ ...test.command, action: "cancel" }),
        { startImmediately: true },
      );
      expect(yield* Deferred.isDone(nextWrite.entered)).toBe(false);
      yield* Deferred.succeed(narrating.release, undefined);
      yield* Deferred.await(nextWrite.entered);
      yield* Deferred.succeed(nextWrite.release, undefined);
      expect(yield* Fiber.join(cancel)).toMatchObject({ phase: "stopped" });
      yield* first.close;

      const second = yield* test.open();
      expect(yield* second.jobs.execute({ ...test.command, action: "status" })).toMatchObject({
        phase: "stopped",
      });
    }),
  );

  it.effect("keeps a cancelled job running until its stopped record is saved", () =>
    Effect.gen(function* () {
      const test = yield* podcastFixture();
      const narration = test.gate(spoken);
      const { jobs, until } = yield* test.open();
      const status = { ...test.command, action: "status" } as const;
      yield* jobs.execute(test.command);
      yield* Deferred.await(narration.entered);
      const stopped = test.holdWrite(
        (name, text) => name === "record.json" && text.includes('"phase":"stopped"'),
        { fail: true },
      );
      const cancel = yield* Effect.forkChild(jobs.execute({ ...status, action: "cancel" }));
      yield* Deferred.await(stopped.entered);
      // Its record still says narrating, but the job is live, not interrupted.
      expect(yield* jobs.execute(status)).toMatchObject({ phase: "narrating" });
      yield* Deferred.succeed(stopped.release, undefined);
      expect(yield* Fiber.join(cancel).pipe(Effect.flip)).toMatchObject({
        detail: "Could not save this episode’s narration record.",
      });
      expect(yield* jobs.execute(status)).toMatchObject({ phase: "narrating" });
      yield* Deferred.succeed(narration.release, undefined);
      yield* until("ready");
    }),
  );

  it.effect("reports failure to open views even when the failure record cannot be written", () =>
    Effect.gen(function* () {
      const test = yield* podcastFixture();
      const { jobs, until } = yield* test.open();
      const narration = test.gate(spoken);
      yield* jobs.execute(test.command);
      yield* Deferred.await(narration.entered);
      const stage = test.holdWrite(
        (name, text) => name === "record.json" && text.includes('"audioStaged":true'),
        { fail: true },
      );
      const failure = test.holdWrite(
        (name, text) => name === "record.json" && text.includes('"phase":"failed"'),
        { fail: true },
      );
      yield* Deferred.succeed(narration.release, undefined);
      yield* Deferred.await(stage.entered);
      yield* Deferred.succeed(stage.release, undefined);
      yield* Deferred.await(failure.entered);
      yield* Deferred.succeed(failure.release, undefined);
      expect(yield* until("failed")).toMatchObject({
        audioStaged: true,
        message: expect.stringContaining("record"),
      });
      expect(yield* jobs.execute({ ...test.command, action: "status" })).toMatchObject({
        phase: "interrupted",
        audioStaged: true,
      });
    }),
  );

  it.effect("rejects a recording replaced while restoring its missing script", () =>
    Effect.gen(function* () {
      const test = yield* podcastFixture();
      const { jobs, until } = yield* test.open();
      yield* jobs.execute(test.command);
      yield* Deferred.succeed(test.gate(spoken).release, undefined);
      yield* until("ready");
      yield* test.fs.remove(test.transcriptPath);
      const write = test.holdWrite((name) => name.endsWith(".md"));
      const { narrator: _, ...publishOnly } = test.command;
      const restore = yield* Effect.forkChild(Effect.exit(jobs.execute(publishOnly)));
      yield* Deferred.await(write.entered);
      yield* test.fs.writeFileString(test.audioPath, "a different recording");
      yield* Deferred.succeed(write.release, undefined);
      expect(Exit.isFailure(yield* Fiber.join(restore))).toBe(true);
      expect(yield* test.fs.readFileString(test.audioPath)).toBe("a different recording");
      expect(test.calls()).toBe(1);
    }),
  );

  it.effect("expires the save-only retry with its staged audio", () =>
    Effect.gen(function* () {
      const test = yield* podcastFixture();
      const { jobs, until } = yield* test.open();
      const started = yield* jobs.execute(test.command);
      yield* Deferred.await(test.gate(spoken).entered);
      yield* test.fs.writeFileString(test.audioPath, "conflicting audio");
      yield* Deferred.succeed(test.gate(spoken).release, undefined);
      expect((yield* until("failed")).audioStaged).toBe(true);
      yield* test.fs.remove(test.audioPath);
      yield* test.fs.remove((yield* test.stagedPath(started?.jobId))!);
      const { narrator: _, ...publishOnly } = test.command;
      expect(
        (yield* jobs.execute({ ...publishOnly, action: "status" }))?.audioStaged,
      ).toBeUndefined();
      expect(Exit.isFailure(yield* Effect.exit(jobs.execute(publishOnly)))).toBe(true);
      expect(test.calls()).toBe(1);
    }),
  );

  it.effect("keeps a publishing job saving until its ready record is saved", () =>
    Effect.gen(function* () {
      const test = yield* podcastFixture();
      const audioWrite = test.holdWrite((file) => file === `Podcasts/${test.command.stem}.mp3`);
      const readyWrite = test.holdWrite(
        (name, text) => name === "record.json" && text.includes('"phase":"ready"'),
      );
      const { jobs } = yield* test.open();
      const cancel = { ...test.command, action: "cancel" } as const;
      yield* jobs.execute(test.command);
      yield* Deferred.succeed(test.gate(spoken).release, undefined);

      // Saving the episode's files holds no lock, so a cancel answers at once.
      yield* Deferred.await(audioWrite.entered);
      expect(yield* jobs.execute(cancel)).toMatchObject({ phase: "saving" });
      yield* Deferred.succeed(audioWrite.release, undefined);

      yield* Deferred.await(readyWrite.entered);
      const nextWrite = test.holdWrite((name) => name === "private-write");
      const late = yield* Effect.forkChild(jobs.execute(cancel), { startImmediately: true });
      expect(yield* Deferred.isDone(nextWrite.entered)).toBe(false);
      yield* Deferred.succeed(readyWrite.release, undefined);
      expect(yield* Fiber.join(late)).toMatchObject({ phase: "ready" });
      expect(yield* jobs.execute({ ...test.command, action: "status" })).toMatchObject({
        phase: "ready",
      });
    }),
  );

  it.effect("runs one job per output file whether or not its version is named", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const test = yield* podcastFixture();
      const { jobs } = yield* test.open();
      const episode = yield* jobs.create(
        { projectId: test.projectId },
        { title: "Versions", script: "One output." },
      );
      const stem = episode.scriptPath.slice("Podcasts/".length, -3);
      const transcript = yield* test.fs.readFileString(path.join(test.cwd, episode.scriptPath));
      const target = { ...test.command, stem, transcript };
      const named = yield* jobs.execute({ ...target, versionId: episode.scriptVersionId! });
      yield* Deferred.await(test.gate("One output.").entered);
      expect(yield* jobs.execute(target)).toMatchObject({ jobId: named?.jobId });
      expect(
        yield* jobs.execute({ projectId: test.projectId, stem, action: "status" }),
      ).toMatchObject({ jobId: named?.jobId, phase: "narrating" });
      expect(
        yield* jobs
          .execute({ ...target, versionId: "00000000-0000-4000-8000-000000000000" })
          .pipe(Effect.flip),
      ).toMatchObject({ detail: "This script is not the version of the episode it names." });
      expect(test.calls()).toBe(1);
    }),
  );

  it.effect("opens each subscription with episodes and coalesces a slow reader's events", () =>
    Effect.gen(function* () {
      const test = yield* podcastFixture();
      const { jobs, until } = yield* test.open();
      const slow = yield* jobs.subscribe({ projectId: test.projectId });
      expect(yield* slow.pipe(Stream.take(1), Stream.runCollect)).toEqual([{ type: "episodes" }]);

      const started = yield* jobs.execute(test.command);
      yield* Deferred.succeed(test.gate(spoken).release, undefined);
      yield* until("ready");
      // Saving the script and publishing both changed files; every job state but the last is gone.
      expect(yield* slow.pipe(Stream.take(2), Stream.runCollect)).toMatchObject([
        { type: "episodes" },
        { type: "job", stem: test.command.stem, state: { jobId: started?.jobId, phase: "ready" } },
      ]);
    }),
  );

  it.effect("never lets a stale view of another version read or stop a job", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const test = yield* podcastFixture();
      const { jobs } = yield* test.open();
      const episode = yield* jobs.create(
        { projectId: test.projectId },
        { title: "Versioned", script: "The current version." },
      );
      const stem = episode.scriptPath.slice("Podcasts/".length, -3);
      const transcript = yield* test.fs.readFileString(path.join(test.cwd, episode.scriptPath));
      const current = { projectId: test.projectId, stem, versionId: episode.scriptVersionId! };
      const started = yield* jobs.execute({ ...test.command, ...current, transcript });
      yield* Deferred.await(test.gate("The current version.").entered);
      const stale = { ...current, versionId: "00000000-0000-4000-8000-000000000000" };
      expect(yield* jobs.execute({ ...stale, action: "cancel" })).toBeNull();
      expect(yield* jobs.execute({ ...stale, action: "status" })).toBeNull();
      expect(yield* jobs.execute({ ...current, action: "status" })).toMatchObject({
        jobId: started?.jobId,
        phase: "narrating",
      });
    }),
  );

  it.effect("never lets a view naming a version read or stop an unversioned job", () =>
    Effect.gen(function* () {
      const test = yield* podcastFixture();
      const { jobs } = yield* test.open();
      const started = yield* jobs.execute(test.command);
      yield* Deferred.await(test.gate(spoken).entered);
      const named = {
        projectId: test.projectId,
        stem: test.command.stem,
        versionId: "00000000-0000-4000-8000-000000000000",
      };
      expect(yield* jobs.execute({ ...named, action: "cancel" })).toBeNull();
      expect(yield* jobs.execute({ ...named, action: "status" })).toBeNull();
      expect(yield* jobs.execute({ ...test.command, action: "status" })).toMatchObject({
        jobId: started?.jobId,
        phase: "narrating",
      });
    }),
  );

  it.effect("keeps a job started while the startup sweep clears its old folder", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const test = yield* podcastFixture();
      const digest = (text: string) =>
        revisionForBytes(new TextEncoder().encode(text)).slice("sha256:".length);
      const episode = path.join(test.storageRoot, digest(test.cwd), digest(test.command.stem));
      // Abandoned audio a month old: the sweep removes this episode's whole folder.
      const abandoned = path.join(episode, "abandoned-job.mp3");
      yield* test.fs.makeDirectory(episode, { recursive: true });
      yield* test.fs.writeFileString(abandoned, "old audio");
      const monthAgo = (yield* Clock.currentTimeMillis) / 1000 - 31 * 24 * 60 * 60;
      yield* test.fs.utimes(abandoned, monthAgo, monthAgo);
      const removal = test.holdWrite((name) => name === `remove:${episode}`);
      const firstRead = test.holdWrite((name) => name === "read:record.json");

      const first = yield* test.open();
      yield* Deferred.await(removal.entered);
      // The first suspension must be the sweep gate, before any record read.
      const start = yield* Effect.forkChild(first.jobs.execute(test.command), {
        startImmediately: true,
      });
      expect(yield* Deferred.isDone(firstRead.entered)).toBe(false);
      yield* Deferred.succeed(removal.release, undefined);
      yield* Deferred.await(firstRead.entered);
      yield* Deferred.succeed(firstRead.release, undefined);
      const started = yield* Fiber.join(start);
      yield* Deferred.await(test.gate(spoken).entered);
      yield* first.close;

      const second = yield* test.open();
      expect(yield* second.jobs.execute({ ...test.command, action: "status" })).toMatchObject({
        jobId: started?.jobId,
        phase: "interrupted",
      });
    }),
  );

  it.effect("clears week-old staged audio and month-old job folders when it starts", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const test = yield* podcastFixture();
      // Ages are whole days from the clock the sweep reads; minutes of drift cannot cross them.
      const now = yield* Clock.currentTimeMillis;
      const day = 24 * 60 * 60 * 1000;
      const project = path.join(test.storageRoot, "sweep-project");
      const file = Effect.fn("file")(function* (relativePath: string, ageInDays: number) {
        const target = path.join(project, relativePath);
        yield* test.fs.makeDirectory(path.dirname(target), { recursive: true });
        yield* test.fs.writeFileString(target, "synthetic");
        const seconds = (now - ageInDays * day) / 1000;
        yield* test.fs.utimes(target, seconds, seconds);
        return target;
      });
      const abandoned = yield* file("abandoned/record.json", 31);
      yield* file("abandoned/job.mp3", 31);
      const record = yield* file("active/record.json", 1);
      const fresh = yield* file("active/fresh.mp3", 6);
      const stale = yield* file("active/stale.mp3", 8);
      yield* test.open();
      const gone = (target: string) =>
        test.fs.exists(target).pipe(Effect.repeat({ until: (exists) => !exists }));
      yield* gone(stale);
      yield* gone(path.dirname(abandoned));
      expect(yield* test.fs.exists(record)).toBe(true);
      expect(yield* test.fs.exists(fresh)).toBe(true);
    }),
  );

  it.effect("creates, lists and revises the panel’s podcast files and shares their jobs", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const test = yield* podcastFixture();
      const narration = test.gate("The first episode.");
      const first = yield* test.open();
      const { jobs } = first;
      const { cwd, projectId } = test;
      const project = { projectId };
      yield* test.fs.writeFileString(path.join(cwd, "notes.md"), "Synthetic source");
      const episode = yield* jobs.create(project, {
        title: "Soil moisture",
        script: "The first episode.",
        sources: ["notes.md"],
      });
      expect(episode.episodeId).toBe(episode.scriptVersionId);
      yield* test.fs.writeFileString(path.join(cwd, "Podcasts", "Older show.MP3"), "old audio");
      expect(yield* jobs.list(project, {})).toEqual({
        episodes: [
          { title: "Older show", audioFile: "Podcasts/Older show.MP3" },
          { title: "Soil moisture", scriptPath: episode.scriptPath },
        ],
      });
      expect(yield* jobs.read(project, episode)).toEqual(episode);
      const input = { ...episode, provider: "openai", engineId: "test" } as const;
      const actor = {
        threadId: ThreadId.make("podcast-agent"),
        projectId,
        unattended: false,
        scheduledTaskId: "podcast-task",
      };
      const started = yield* jobs.startSaved(project, input, actor);
      yield* Deferred.await(narration.entered);
      const stem = episode.scriptPath.slice("Podcasts/".length, -3);
      const panelTarget = { projectId, stem, versionId: episode.scriptVersionId! };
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
      const retry = yield* second.jobs.startSaved(project, input, actor);
      expect(retry?.jobId).not.toBe(started?.jobId);
      const audioPath = path.join(cwd, "Podcasts", `${stem}.mp3`);
      yield* test.fs.writeFileString(audioPath, "unrelated recording");
      yield* Deferred.succeed(narration.release, undefined);
      yield* second.until("failed", stem);
      expect(test.agents).toEqual([
        { ...actor, unattended: true },
        { ...actor, unattended: true },
      ]);
      yield* second.close;
      yield* test.fs.remove(audioPath);

      const third = yield* test.open();
      const transcript = yield* test.fs.readFileString(path.join(cwd, episode.scriptPath));
      const recovered = yield* third.jobs.execute({ ...panelTarget, action: "start", transcript });
      expect(recovered?.jobId).toBe(retry?.jobId);
      yield* third.until("ready", stem);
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
          .edit(project, { ...episode, revision: edited.revision, script: "A stale edit." })
          .pipe(Effect.flip),
      ).toBeInstanceOf(Error);
      expect(
        yield* third.jobs
          .read({ projectId: ProjectId.make("other-project") }, episode)
          .pipe(Effect.flip),
      ).toBeInstanceOf(Error);
      expect(
        yield* third.jobs.read(project, { scriptPath: "Podcasts/../notes.md" }).pipe(Effect.flip),
      ).toBeInstanceOf(Error);
    }),
  );

  it.effect("starts an agent's Grok podcast on the Scient Agent signed in to Grok", () =>
    Effect.gen(function* () {
      const said: string[] = [];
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
              said.push(`${id}:${speaker}:${text}`);
              return new TextEncoder().encode("synthetic Grok MP3");
            }),
        }) as unknown as ScientProviderInstance;
      const actor = {
        threadId: ThreadId.make("podcast-agent"),
        projectId: ProjectId.make("test-podcast-project"),
        unattended: false,
        scheduledTaskId: "podcast-task",
      };
      const signedOutOnly = yield* podcastFixture({ instances: [agent("signed-out", false)] });
      const lone = yield* signedOutOnly.open();
      const loneProject = { projectId: signedOutOnly.projectId };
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

      const test = yield* podcastFixture({
        instances: [agent("signed-out", false), agent("grok", true)],
      });
      const { jobs, until, close } = yield* test.open();
      const project = { projectId: test.projectId };
      const episode = yield* jobs.create(project, { title: "Soil", script: "Welcome." });
      yield* jobs.startSaved(project, { ...episode, provider: "grok" }, actor);
      yield* until("ready", episode.scriptPath.slice("Podcasts/".length, -3));
      expect(said).toEqual(["grok:first:Welcome."]);
      expect(test.calls()).toBe(0);
      yield* close;
    }),
  );

  it.effect("saves the Hebrew script and routes both passages with swapped cloud voices", () =>
    Effect.gen(function* () {
      const test = yield* podcastFixture();
      const { jobs, until } = yield* test.open();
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
      ).toMatchObject({ detail: "This engine cannot narrate the episode language." });
      expect(test.passages).toEqual([]);
      const started = yield* jobs.execute(command);
      yield* Deferred.succeed(test.gate(first).release, undefined);
      yield* Deferred.succeed(test.gate(second).release, undefined);
      yield* until("ready");
      const { projectId, stem } = command;
      expect(yield* jobs.execute({ projectId, stem, action: "status" })).toMatchObject({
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
      const recorded = yield* test.fs.readFile(test.audioPath);
      expect(readPodcastRecording(recorded)?.recording).toEqual({
        engine: "openai",
        model: "gpt-realtime-2.1-mini",
        voices: ["cedar", "marin"],
      });
      // Both passages share one job's record of logged accounts.
      const [firstLog, secondLog] = test.loggedAccounts;
      expect(firstLog).toBeInstanceOf(Set);
      expect(secondLog).toBe(firstLog);
    }),
  );

  it.effect(
    "saves an agent's episode in the main project while the agent works in a worktree",
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const test = yield* podcastFixture();
        const { jobs } = yield* test.open();
        const worktree = yield* test.fs.makeTempDirectoryScoped({
          prefix: "scient-podcast-worktree-",
        });
        const environmentId = EnvironmentId.make("podcast-environment");
        const agent = {
          environmentId,
          threadId: ThreadId.make("podcast-worktree-thread"),
          providerSessionId: "session:podcast-worktree",
          providerInstanceId: ProviderInstanceId.make("codex"),
          capabilities: new Set(["podcasts:read", "podcasts:write"] as const),
          issuedAt: 1,
        };
        const binding = yield* decodeBinding({
          schemaVersion: 1,
          bindingId: "binding:podcast-worktree",
          environmentId,
          hostProjectId: test.projectId,
          canonicalRoot: worktree,
          rootFileSystemIdentity: null,
          scientProjectId: null,
          repositoryIdentity: null,
          worktreeIdentity: null,
          lineageBindingId: null,
          trustState: "verified",
          authorityGeneration: 1,
          createdAt: "2026-08-31T00:00:00.000Z",
          lastVerifiedAt: "2026-08-31T00:00:00.000Z",
          supersededBy: null,
        });
        const created = yield* Effect.gen(function* () {
          const toolkit = yield* ScientPodcastsToolkit;
          return yield* toolkit
            .handle("scient_podcast_create", { title: "Field notes", script: "From a worktree." })
            .pipe(Stream.unwrap, Stream.run(Sink.last()), Effect.flatMap(Effect.fromOption));
        }).pipe(
          Effect.provide(
            Layer.mergeAll(
              ScientPodcastsToolkitHandlersLive,
              Layer.succeed(PodcastJobs, jobs),
              Layer.succeed(AgentInvocationContext, {
                ...agent,
                workspace: {
                  binding,
                  scopeRevision: WorkspaceAuthorityScopeRevision.make(1),
                  relation: "only-binding",
                  relatedBindingCount: 0,
                },
              }),
              Layer.succeed(McpInvocationContext, {
                environmentId,
                issuedAt: 1,
                requestNamespace: agent.providerSessionId,
                thread: agent,
                client: undefined,
                capabilities: agent.capabilities,
              }),
              Layer.mock(WorkspaceBindingResolver)({}),
            ),
          ),
        );
        const { scriptPath } = created.result as { readonly scriptPath: string };
        expect(yield* test.fs.exists(path.join(test.cwd, scriptPath))).toBe(true);
        expect(yield* test.fs.exists(path.join(worktree, "Podcasts"))).toBe(false);
      }),
  );

  it.effect("saves and reopens a podcast with an hour-sized payload and long Markdown", () =>
    Effect.gen(function* () {
      const files = yield* WorkspaceFileSystem.WorkspaceFileSystem;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "scient-podcast-save-" });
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
      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "scient-podcast-save-" });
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
      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "scient-podcast-save-" });
      const transcript = "Episode script";
      const audio = Uint8Array.of(1, 2, 3);
      const transcriptOnly = { cwd, stem: "transcript-only", transcript, audio };
      const audioOnly = { ...transcriptOnly, stem: "audio-only" };
      yield* fs.makeDirectory(path.join(cwd, "Podcasts"));
      yield* fs.writeFileString(path.join(cwd, "Podcasts", "transcript-only.md"), transcript);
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
      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "scient-podcast-save-" });
      const transcriptOnly = {
        cwd,
        stem: "script-conflict",
        transcript: "New text",
        audio: Uint8Array.of(1, 2, 3),
      };
      const audioOnly = { ...transcriptOnly, stem: "audio-conflict" };
      yield* fs.makeDirectory(path.join(cwd, "Podcasts"));
      yield* fs.writeFileString(path.join(cwd, "Podcasts", "script-conflict.md"), "Old text");
      yield* fs.writeFile(path.join(cwd, "Podcasts", "audio-conflict.mp3"), Uint8Array.of(4, 5, 6));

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
});
