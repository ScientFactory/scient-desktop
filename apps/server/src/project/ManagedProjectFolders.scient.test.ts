import { retireScratch } from "./ProjectTransfer.ts";
import { zipBytesPromise } from "../scient/conversationFile/scic.test-fixtures.ts";
import { assert, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Scope from "effect/Scope";

import * as ServerConfig from "../config.ts";
import * as GitManager from "../git/GitManager.ts";
import * as GitWorkflow from "../git/GitWorkflowService.ts";
import * as RuntimeLayer from "../orchestration-v2/runtimeLayer.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import * as ProjectEnrichmentService from "./ProjectEnrichmentService.ts";
import * as ProjectFaviconResolver from "./ProjectFaviconResolver.ts";
import * as ProjectService from "./ProjectService.ts";
import * as RepositoryIdentityResolver from "./RepositoryIdentityResolver.ts";
import * as ManagedProjectFolders from "./ManagedProjectFolders.ts";
import * as ProjectCloneTracker from "./ProjectCloneTracker.ts";

const layerGitWorkflow = (vcsProcess?: Layer.Layer<VcsProcess.VcsProcess>) =>
  GitWorkflow.layer.pipe(
    Layer.provide(VcsDriverRegistry.layer.pipe(Layer.provide(vcsProcess ?? VcsProcess.layer))),
    Layer.provide(Layer.mock(GitManager.GitManager)({})),
  );

const layerEnrichment = ProjectEnrichmentService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      Layer.succeed(RepositoryIdentityResolver.RepositoryIdentityResolver, {
        resolve: () => Effect.succeed(null),
      }),
      Layer.succeed(ProjectFaviconResolver.ProjectFaviconResolver, {
        invalidate: () => Effect.void,
        resolvePath: () => Effect.succeed(null),
      }),
    ),
  ),
);

const layerRealGit = GitVcsDriver.layer.pipe(Layer.provide(VcsProcess.layer));

interface HarnessOptions {
  readonly scientProjects?: boolean;
  readonly namedProjectsEnabled?: boolean;
  readonly config?: Partial<ServerConfig.ServerConfig["Service"]>;
  readonly gitWorkflow?: Layer.Layer<GitWorkflow.GitWorkflowService>;
  readonly vcsProcess?: Layer.Layer<VcsProcess.VcsProcess>;
  readonly git?: typeof layerRealGit;
  readonly projects?: (
    real: ProjectService.ProjectService["Service"],
  ) => ProjectService.ProjectService["Service"];
}

const layer = (baseDir: string, options?: HarnessOptions) =>
  ManagedProjectFolders.layerWithOptions({
    namedProjectsEnabled: options?.namedProjectsEnabled ?? true,
    scientProjects: options?.scientProjects ?? false,
  }).pipe(
    Layer.provide(
      options?.projects === undefined
        ? Layer.empty
        : Layer.effect(
            ProjectService.ProjectService,
            ProjectService.ProjectService.pipe(Effect.map(options.projects)),
          ),
    ),
    Layer.provideMerge(RuntimeLayer.layerProjectService),
    Layer.provide(
      Layer.mock(ProjectCloneTracker.ProjectCloneTracker)({ discard: () => Effect.void }),
    ),
    Layer.provideMerge(layerEnrichment),
    Layer.provideMerge(WorkspacePaths.layer),
    Layer.provideMerge(options?.gitWorkflow ?? layerGitWorkflow(options?.vcsProcess)),
    Layer.provideMerge(options?.git ?? layerRealGit),
    Layer.provideMerge(SqlitePersistence.layerMemory),
    Layer.provideMerge(ServerSettings.layerTest()),
    Layer.provideMerge(
      Layer.effect(
        ServerConfig.ServerConfig,
        ServerConfig.ServerConfig.pipe(Effect.map((config) => ({ ...config, ...options?.config }))),
      ).pipe(Layer.provide(ServerConfig.layerTest(baseDir, baseDir))),
    ),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

const withScratch = <A, E>(
  body: (input: {
    readonly baseDir: string;
  }) => Effect.Effect<
    A,
    E,
    | ManagedProjectFolders.ManagedProjectFolders
    | ProjectService.ProjectService
    | NodeServices.NodeServices
    | Scope.Scope
  >,
  options?: HarnessOptions,
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const baseDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-managed-folders-" });
    return yield* body({ baseDir }).pipe(
      Effect.provide(layer(baseDir, options)),
      Effect.provideService(HostProcess.HomeDirectory, baseDir),
    );
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

const git = (cwd: string, args: ReadonlyArray<string>) =>
  ProcessRunner.ProcessRunner.pipe(
    Effect.flatMap((runner) => runner.run({ command: "git", args: ["-C", cwd, ...args] })),
    Effect.provide(ProcessRunner.layer),
  );

it.effect(
  "uses the configured development Scratch root for project and per-thread allocation",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const checkout = yield* fs.makeTempDirectoryScoped({ prefix: "scient-scratch-checkout-" });
      const external = yield* fs.makeTempDirectoryScoped({ prefix: "scient-scratch-external-" });
      yield* git(checkout, ["init", "--quiet"]);
      const baseDir = path.join(checkout, ".scient-next");
      yield* fs.makeDirectory(baseDir);
      const configuredRoot = path.join(external, "scratch");
      yield* Effect.gen(function* () {
        const folders = yield* ManagedProjectFolders.ManagedProjectFolders;
        assert.equal(Option.getOrThrow(yield* folders.scratchRoot), configuredRoot);
        const { projectId } = yield* folders.ensureScratchProject;
        const one = Option.getOrThrow(
          yield* folders.folderForThread({
            projectId,
            threadId: ThreadId.make("scratch-one"),
            text: "First",
          }),
        );
        const two = Option.getOrThrow(
          yield* folders.folderForThread({
            projectId,
            threadId: ThreadId.make("scratch-two"),
            text: "Second",
          }),
        );
        assert.notEqual(one, two);
        assert.equal(path.dirname(one), configuredRoot);
        assert.equal(path.dirname(two), configuredRoot);
        assert.isFalse(yield* fs.exists(path.join(baseDir, "scratch")));
        const projects = yield* ProjectService.ProjectService;
        assert.equal(
          Option.getOrThrow(yield* projects.getById(projectId)).workspaceRoot,
          configuredRoot,
        );
      }).pipe(
        Effect.provide(
          layer(baseDir, {
            config: {
              devUrl: new URL("http://127.0.0.1:1"),
              developmentScratchRoot: configuredRoot,
            },
          }),
        ),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
it.effect("revalidates cached Scratch roots before allocation and rejects redirected roots", () =>
  withScratch(({ baseDir }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const folders = yield* ManagedProjectFolders.ManagedProjectFolders;
      const { projectId } = yield* folders.ensureScratchProject;
      const root = Option.getOrThrow(yield* folders.scratchRoot);
      yield* fs.writeFileString(path.join(root, ".GIT"), "gitdir: /missing");
      const blocked = yield* folders
        .folderForThread({ projectId, threadId: ThreadId.make("blocked-folder"), text: "Blocked" })
        .pipe(Effect.flip);
      assert.equal(blocked._tag, "ScratchFolderError");
      assert.deepEqual(yield* fs.readDirectory(root), [".GIT"]);
      yield* fs.remove(path.join(root, ".GIT"));
      const elsewhere = path.join(baseDir, "elsewhere");
      yield* fs.rename(root, elsewhere);
      yield* fs.symlink(elsewhere, root);
      const redirected = yield* folders.ensureScratchProject.pipe(Effect.flip);
      assert.equal(redirected._tag, "ScratchUnavailableError");
      assert.deepEqual(yield* fs.readDirectory(elsewhere), []);
    }),
  ),
);
it.effect("refuses name-only creation at the service boundary before filesystem or Git work", () =>
  withScratch(
    ({ baseDir }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const folders = yield* ManagedProjectFolders.ManagedProjectFolders;
        const error = yield* folders.createNamedProject({ name: "Denied" }).pipe(Effect.flip);
        assert.equal(error._tag, "NamedProjectUnavailableError");
        assert.isFalse(yield* fs.exists(path.join(baseDir, "projects")));
      }),
    { namedProjectsEnabled: false },
  ),
);

it.effect("creates a blank Scient project by name under the user's Scient Projects folder", () =>
  withScratch(
    ({ baseDir }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const folders = yield* ManagedProjectFolders.ManagedProjectFolders;
        const { workspaceRoot } = yield* folders.createNamedProject({ name: "My course" });
        assert.equal(
          workspaceRoot,
          yield* fs.realPath(path.join(baseDir, "Scient Projects", "My course")),
        );
        for (const file of ["AGENTS.md", "PROJECT.md", ".scient/project.json"]) {
          assert.isTrue(yield* fs.exists(path.join(workspaceRoot, file)));
        }
        assert.isFalse(yield* fs.exists(path.join(workspaceRoot, ".git")));
      }),
    { scientProjects: true },
  ),
);

it.effect("creates initialized projects with visible Unicode names and never reuses a folder", () =>
  withScratch(
    ({ baseDir }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const folders = yield* ManagedProjectFolders.ManagedProjectFolders;
        const name = "ביולוגיה 101";
        const input = { name, parentDirectory: baseDir, startingPoint: "study" as const };
        const { workspaceRoot } = yield* folders.createNamedProject(input);
        assert.equal(workspaceRoot, yield* fs.realPath(path.join(baseDir, name)));
        assert.isTrue(yield* fs.exists(path.join(workspaceRoot, ".scient", "project.json")));
        assert.isTrue(yield* fs.exists(path.join(workspaceRoot, "AGENTS.md")));
        assert.include(yield* fs.readFileString(path.join(workspaceRoot, "PROJECT.md")), "Study");
        assert.isFalse(yield* fs.exists(path.join(workspaceRoot, ".git")));
        yield* fs.writeFileString(path.join(workspaceRoot, "notes"), "keep");
        for (const invalid of [
          name,
          "..",
          "../escape",
          "a/b",
          "a\\b",
          "CON.txt",
          "COM¹",
          "lpt².doc",
          "COM³",
        ]) {
          const err = yield* folders
            .createNamedProject({ ...input, name: invalid })
            .pipe(Effect.flip);
          assert.equal(err._tag, "ScientProjectStartError");
        }
        assert.equal(yield* fs.readFileString(path.join(workspaceRoot, "notes")), "keep");
      }),
    { scientProjects: true },
  ),
);

it.effect("reports the preserved folder when registration fails after setup", () =>
  withScratch(
    ({ baseDir }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const folders = yield* ManagedProjectFolders.ManagedProjectFolders;
        const input = { name: "My course", parentDirectory: baseDir };
        const root = path.join(baseDir, input.name);
        const failure = yield* folders.createNamedProject(input).pipe(Effect.flip);
        assert.include(failure.message, root);
        assert.isTrue(yield* fs.exists(path.join(root, ".scient", "project.json")));
        const retry = yield* folders.createNamedProject(input).pipe(Effect.flip);
        assert.include(retry.message, root);
        assert.include(retry.message, "already exists");
      }),
    {
      scientProjects: true,
      projects: (real) => ({
        ...real,
        create: () =>
          Effect.fail(
            new ProjectService.ProjectOperationError({
              operation: "dispatch-project-command",
              cause: new Error("Registration failed"),
            }),
          ),
      }),
    },
  ),
);

it.effect(
  "imports a verified archive into a new Scient folder and refuses collisions, unsafe paths and damaged files",
  () =>
    withScratch(
      ({ baseDir }) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const folders = yield* ManagedProjectFolders.ManagedProjectFolders;
          const zipPath = path.join(baseDir, "course.zip");
          const bytes = Buffer.from("lecture 1");
          const write = (files: Parameters<typeof zipBytesPromise>[0]) =>
            Effect.promise(() => zipBytesPromise(files)).pipe(
              Effect.flatMap((data) => fs.writeFile(zipPath, data)),
            );
          yield* write([
            { path: "__MACOSX/._course", bytes },
            { path: ".DS_Store", bytes },
            { path: "course/.DS_Store", bytes },
            { path: "course/notes.txt", bytes },
            { path: "course/run", mode: 0o100755, bytes },
          ]);
          const input = { name: "Course", zipPath };
          const created = yield* folders.createNamedProject(input);
          assert.equal(
            yield* fs.readFileString(path.join(created.workspaceRoot, "notes.txt")),
            "lecture 1",
          );
          assert.isTrue(
            yield* fs.exists(path.join(created.workspaceRoot, ".scient", "project.json")),
          );
          assert.isTrue(yield* fs.exists(zipPath));
          assert.isFalse(yield* fs.exists(path.join(created.workspaceRoot, ".DS_Store")));
          assert.isFalse(yield* fs.exists(path.join(created.workspaceRoot, "__MACOSX")));
          if ((yield* HostProcess.Platform) !== "win32")
            assert.equal(
              (yield* fs.stat(path.join(created.workspaceRoot, "run"))).mode & 0o777,
              0o700,
            );
          assert.match(
            (yield* folders.createNamedProject(input).pipe(Effect.flip)).message,
            /already exists/,
          );
          for (const files of [
            [
              { path: "A/x", bytes },
              { path: "a/y", bytes },
            ],
            [{ path: "COM².txt", bytes }],
            [{ path: "link", mode: 0o120777, bytes }],
            [{ path: ".scient/project.json", bytes }],
            [{ path: "wrapper/.scient/project.json", bytes }],
          ]) {
            yield* write(files);
            yield* folders.createNamedProject({ name: "Unsafe", zipPath }).pipe(Effect.flip);
          }
          yield* fs.writeFileString(zipPath, "bad");
          yield* folders.createNamedProject({ name: "Unsafe", zipPath }).pipe(Effect.flip);
          assert.isFalse(yield* fs.exists(path.join(baseDir, "Scient Projects", "Unsafe")));
        }),
      { scientProjects: true },
    ),
);

it.effect("refuses nested destinations and recovers files changed after verification", () =>
  withScratch(
    ({ baseDir }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const platform = yield* HostProcess.Platform;
        const folders = yield* ManagedProjectFolders.ManagedProjectFolders;
        const source = path.join(baseDir, "scratch");
        yield* fs.makeDirectory(source);
        yield* fs.writeFileString(path.join(source, "plan.md"), "original");
        yield* folders
          .createNamedProject({ name: "Nested", parentDirectory: source }, source)
          .pipe(Effect.flip);
        assert.isFalse(yield* fs.exists(path.join(source, "Nested")));
        const { workspaceRoot } = yield* folders.createNamedProject({ name: "Thesis" }, source);
        assert.equal(yield* fs.readFileString(path.join(workspaceRoot, "plan.md")), "original");
        assert.isTrue(yield* fs.exists(path.join(workspaceRoot, ".scient", "project.json")));
        // An editor can replace the file atomically, breaking its link to the project.
        yield* fs.writeFileString(path.join(source, "revision"), "late change");
        yield* fs.rename(path.join(source, "revision"), path.join(source, "plan.md"));
        const recovery = yield* Effect.promise(() =>
          retireScratch(source, workspaceRoot, platform),
        );
        assert.isDefined(recovery);
        assert.equal(
          yield* fs.readFileString(path.join(recovery!, "original", "plan.md")),
          "late change",
        );
        assert.equal(yield* fs.readFileString(path.join(workspaceRoot, "plan.md")), "original");
      }),
    { scientProjects: true },
  ),
);

it.effect("preserves Python and npm links, and keeps a failed project name available", () =>
  withScratch(
    ({ baseDir }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const platform = yield* HostProcess.Platform;
        const folders = yield* ManagedProjectFolders.ManagedProjectFolders;
        const source = path.join(baseDir, "source");
        const input = { name: "Example", parentDirectory: baseDir };
        yield* fs.makeDirectory(path.join(source, ".scient"), { recursive: true });
        yield* fs.writeFileString(path.join(source, ".scient", "project.json"), "broken");
        yield* folders.createNamedProject(input, source).pipe(Effect.flip);
        assert.isFalse(yield* fs.exists(path.join(baseDir, input.name)));
        yield* fs.remove(path.join(source, ".scient"), { recursive: true });
        yield* fs.writeFileString(path.join(source, "script"), "run");
        if (platform !== "win32") {
          yield* fs.symlink("script", path.join(source, "bin"));
          yield* fs.symlink(path.join(baseDir, "python3"), path.join(source, "python"));
        }
        const writer = yield* fs.open(path.join(source, "script"), { flag: "a" });
        const { workspaceRoot } = yield* folders.createNamedProject(input, source);
        if (platform !== "win32") {
          assert.equal(yield* fs.readLink(path.join(workspaceRoot, "bin")), "script");
          assert.equal(
            yield* fs.readLink(path.join(workspaceRoot, "python")),
            path.join(baseDir, "python3"),
          );
        }
        assert.isUndefined(
          yield* Effect.promise(() => retireScratch(source, workspaceRoot, platform)),
        );
        assert.equal(yield* fs.realPath(source), yield* fs.realPath(workspaceRoot));
        yield* writer.writeAll(new TextEncoder().encode(" later"));
        assert.equal(yield* fs.readFileString(path.join(workspaceRoot, "script")), "run later");
      }),
    { scientProjects: true },
  ),
);

it.effect("retains independent copies for writers when a volume cannot share file handles", () =>
  withScratch(({ baseDir }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const platform = yield* HostProcess.Platform;
      const source = path.join(baseDir, "source");
      const destination = path.join(baseDir, "target");
      yield* fs.makeDirectory(source);
      yield* fs.makeDirectory(destination);
      for (const dir of [source, destination])
        yield* fs.writeFileString(path.join(dir, "notes"), "same");
      const recovery = yield* Effect.promise(() => retireScratch(source, destination, platform));
      assert.isDefined(recovery);
      assert.equal(yield* fs.readFileString(path.join(recovery!, "original", "notes")), "same");
      assert.equal(yield* fs.realPath(source), yield* fs.realPath(destination));
    }),
  ),
);
