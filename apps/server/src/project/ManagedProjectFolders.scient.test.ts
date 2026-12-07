import { assert, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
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
    return yield* body({ baseDir }).pipe(Effect.provide(layer(baseDir, options)));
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
