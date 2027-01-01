import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ManagedPolicyDocument } from "@t3tools/contracts/managedPolicy";
import type { ProjectTrackedFolder } from "@t3tools/contracts/project";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import type * as Scope from "effect/Scope";
import * as HostProcess from "@t3tools/shared/HostProcess";

import * as ServerConfig from "../config.ts";
import { isHardLinkTo } from "../scient/workspace/ProjectFolderLinks.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as TaskFolders from "./TaskFolders.ts";
import * as TaskFolderStore from "./TaskFolderStore.ts";
import {
  layerTaskFoldersWithGit,
  taskFoldersTestProjectId as projectId,
  type TaskFoldersTestState,
} from "./TaskFolders.testkit.ts";
import { withWorkspaceLease } from "./workspaceLease.ts";

const layerFor = (state: TaskFoldersTestState, policy?: ManagedPolicyDocument) =>
  layerTaskFoldersWithGit(state, policy).pipe(
    Layer.provideMerge(
      GitVcsDriver.layer.pipe(
        Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-task-folders-" })),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  );

const fixture = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const tmp = yield* fileSystem.realPath(
    yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-task-folders-" }),
  );
  const run = (cwd: string, ...args: ReadonlyArray<string>) =>
    git
      .execute({ operation: "task-folders-test", cwd, args })
      .pipe(Effect.map((result) => result.stdout.trim()));
  const repository = Effect.fnUntraced(function* (relative: string) {
    const folder = path.join(tmp, relative);
    yield* fileSystem.makeDirectory(folder, { recursive: true });
    yield* run(folder, "init", "-b", "main");
    yield* run(folder, "config", "user.email", "task-folders@example.test");
    yield* run(folder, "config", "user.name", "Task folders");
    yield* fileSystem.writeFileString(path.join(folder, "README.md"), `${relative}\n`);
    yield* run(folder, "add", ".");
    yield* run(folder, "commit", "-m", "initial");
    return folder;
  });
  const isLink = (target: string) =>
    fileSystem.readLink(target).pipe(Effect.option, Effect.map(Option.isSome));
  const worktreeCount = (folder: string) =>
    run(folder, "worktree", "list", "--porcelain").pipe(
      Effect.map((listed) => listed.split("\n").filter((line) => line.startsWith("worktree "))),
      Effect.map((worktrees) => worktrees.length),
    );
  return { fileSystem, path, tmp, run, repository, isLink, worktreeCount };
});

const tracked = (...folders: ReadonlyArray<string>): ReadonlyArray<ProjectTrackedFolder> =>
  folders.map((folder) => ({ path: folder, name: folder.split(/[\\/]/).at(-1)! }));

const create = Effect.fnUntraced(function* (
  branch: string,
  repositories?: ReadonlyArray<{ readonly path: string }>,
  baseBranch?: string,
) {
  const taskFolders = yield* TaskFolders.TaskFolders;
  const plan = yield* taskFolders.plan({ projectId, repositories });
  assert.isNotNull(plan);
  return yield* taskFolders.create({
    plan: plan!,
    branch,
    projectStart: { refName: "main", baseRefName: "main" },
    baseBranch,
    startFromOrigin: false,
    projectCommands: "permitted",
  });
});

const withState = <A, E>(
  test: (
    state: TaskFoldersTestState,
  ) => Effect.Effect<A, E, Layer.Success<ReturnType<typeof layerFor>> | Scope.Scope>,
  policy?: ManagedPolicyDocument,
) => {
  const state: TaskFoldersTestState = { workspaceRoot: "/unset", trackedFolders: [], thread: null };
  return test(state).pipe(Effect.provide(layerFor(state, policy)), Effect.scoped);
};

it.live("keeps a recovery checkout's Git registration in a guarded storage sweep", () =>
  withState((state) =>
    Effect.gen(function* () {
      const { fileSystem, path, tmp, run, repository } = yield* fixture;
      const shop = path.join(tmp, "shop");
      const api = yield* repository("shop/api");
      state.workspaceRoot = shop;
      state.trackedFolders = tracked(api);
      const { taskFolder } = yield* create("feature");
      const checkout = taskFolder.repositories[0]!;
      const recovery = path.join(tmp, "recovery");
      yield* run(api, "worktree", "move", checkout.worktreePath, recovery);
      const adminDir = yield* run(recovery, "rev-parse", "--absolute-git-dir");
      yield* fileSystem.remove(path.join(recovery, ".git"));

      const taskFolders = yield* TaskFolders.TaskFolders;
      yield* taskFolders.remove({
        root: taskFolder.root,
        force: false,
        forget: false,
        projectCommands: "request-not-permitted",
        removeCheckout: () => Effect.die("The original checkout is absent"),
      });

      assert.isTrue(yield* fileSystem.exists(adminDir));
      assert.include(yield* run(api, "worktree", "list", "--porcelain"), recovery);
    }),
  ),
);

it.live("removes a task folder only after an add in progress lands, with what it added", () =>
  withState((state) =>
    Effect.gen(function* () {
      const { fileSystem, path, tmp, run, repository, worktreeCount } = yield* fixture;
      const taskFolders = yield* TaskFolders.TaskFolders;
      const store = yield* TaskFolderStore.TaskFolderStore;
      const shop = path.join(tmp, "shop");
      const api = yield* repository("shop/api");
      const web = yield* repository("shop/web");
      state.workspaceRoot = shop;
      state.trackedFolders = tracked(api, web);
      const { taskFolder } = yield* create("feature", [{ path: api }]);
      const root = taskFolder.root;

      // Adding a repository holds this lease while it checks the repository out and records it.
      const removal = yield* withWorkspaceLease(
        path.resolve(taskFolder.projectPath),
        Effect.gen(function* () {
          const pending = yield* taskFolders
            .removeWorktree({ cwd: api, path: root, force: false, projectCommands: "permitted" })
            .pipe(Effect.forkChild);
          yield* run(web, "worktree", "add", "-q", "-b", "feature", path.join(root, "web"));
          yield* store.put({
            ...taskFolder,
            repositories: [
              ...taskFolder.repositories,
              { repositoryPath: web, worktreePath: path.join(root, "web"), name: "web" },
            ],
          });
          assert.isTrue(yield* fileSystem.exists(path.join(root, "api", "README.md")));
          return pending;
        }),
      );

      yield* Fiber.join(removal);
      assert.isFalse(yield* fileSystem.exists(root));
      assert.equal(yield* worktreeCount(api), 1);
      assert.equal(yield* worktreeCount(web), 1);
      assert.isNull(yield* taskFolders.find(root));
    }),
  ),
);

it.live("reports a restore that rebuilt a checkout, so its setup runs again", () =>
  withState((state) =>
    Effect.gen(function* () {
      const { fileSystem, path, tmp, run, repository } = yield* fixture;
      const shop = path.join(tmp, "shop");
      const web = yield* repository("shop/web");
      state.workspaceRoot = shop;
      state.trackedFolders = tracked(web);
      const { taskFolder } = yield* create("feature");
      const taskFolders = yield* TaskFolders.TaskFolders;

      const intact = yield* taskFolders.restore({
        taskFolder,
        branch: "feature",
        projectCommands: "permitted",
        recreate: () => Effect.die("nothing is missing"),
      });
      assert.isFalse(intact);

      const webWorktree = path.join(taskFolder.root, "web");
      yield* fileSystem.remove(webWorktree, { recursive: true });
      const rebuilt = yield* taskFolders.restore({
        taskFolder,
        branch: "feature",
        projectCommands: "permitted",
        recreate: ({ repositoryPath, worktreePath }) =>
          run(repositoryPath, "worktree", "prune").pipe(
            Effect.andThen(run(repositoryPath, "worktree", "add", "-q", worktreePath, "feature")),
          ),
      });
      assert.isTrue(rebuilt);
      assert.equal(yield* run(webWorktree, "symbolic-ref", "--short", "HEAD"), "feature");
    }),
  ),
);

// An imported worktree can end in whitespace: `feature ` is a sibling of `feature`, and
// `feature /nested` lies inside it.
it.live("finds the threads inside a worktree whose name ends in whitespace", () =>
  withState(() =>
    Effect.gen(function* () {
      const { fileSystem, path, tmp } = yield* fixture;
      const spaced = path.join(tmp, "feature ");
      const sibling = path.join(tmp, "feature");
      yield* fileSystem.makeDirectory(path.join(spaced, "nested"), { recursive: true });
      yield* fileSystem.makeDirectory(sibling);
      const bindings = [
        { threadId: ThreadId.make("nested"), worktreePath: path.join(spaced, "nested") },
        { threadId: ThreadId.make("sibling"), worktreePath: sibling },
      ];
      assert.deepStrictEqual(yield* TaskFolders.findWorktreeThreadIds(bindings, spaced), [
        ThreadId.make("nested"),
      ]);
      assert.deepStrictEqual(yield* TaskFolders.findWorktreeThreadIds(bindings, sibling), [
        ThreadId.make("sibling"),
      ]);
    }),
  ),
);

it.live("keeps a worktree whose name ends in whitespace while a project lies inside it", () =>
  withState((state) =>
    Effect.gen(function* () {
      const { fileSystem, path, tmp, run, repository } = yield* fixture;
      const api = yield* repository("api");
      state.workspaceRoot = api;
      const spaced = path.join(tmp, "feature ");
      const sibling = path.join(tmp, "feature");
      yield* run(api, "worktree", "add", "-q", "-b", "spaced", spaced);
      yield* fileSystem.makeDirectory(path.join(spaced, "nested"));
      yield* fileSystem.makeDirectory(sibling);
      const taskFolders = yield* TaskFolders.TaskFolders;
      const remove = taskFolders.removeWorktree({
        cwd: api,
        path: spaced,
        force: true,
        projectCommands: "permitted",
      });

      state.otherProjectRoots = [path.join(spaced, "nested")];
      const refused = yield* Effect.result(remove);
      assert.equal(refused._tag, "Failure");
      assert.isTrue(yield* fileSystem.exists(spaced));
      if (refused._tag === "Failure") assert.include(refused.failure.message, "still used");

      // A project in the sibling folder does not hold this worktree.
      state.otherProjectRoots = [sibling];
      yield* remove;
      assert.isFalse(yield* fileSystem.exists(spaced));
      assert.isTrue(yield* fileSystem.exists(sibling));
    }),
  ),
);

// Windows without Developer Mode refuses a symbolic link to anyone but an administrator (EPERM).
// Only the service sees this host: Git and its processes still run on the real one.
const layerRefusingSymlinks = Layer.mergeAll(
  Layer.effect(
    FileSystem.FileSystem,
    Effect.map(FileSystem.FileSystem, (fileSystem): FileSystem.FileSystem => ({
      ...fileSystem,
      symlink: (_target, path) =>
        Effect.fail(
          PlatformError.systemError({
            _tag: "PermissionDenied",
            module: "FileSystem",
            method: "symlink",
            pathOrDescriptor: path,
            cause: Object.assign(new Error("EPERM: operation not permitted, symlink"), {
              code: "EPERM",
            }),
          }),
        ),
    })),
  ).pipe(Layer.provide(NodeServices.layer)),
  Layer.succeed(HostProcess.Platform, "win32"),
);

const withSymlinksRefused = <A, E>(
  test: (
    state: TaskFoldersTestState,
  ) => Effect.Effect<A, E, Layer.Success<ReturnType<typeof layerFor>> | Scope.Scope>,
) => {
  const state: TaskFoldersTestState = { workspaceRoot: "/unset", trackedFolders: [], thread: null };
  return test(state).pipe(
    Effect.provide(
      layerTaskFoldersWithGit(state, undefined, layerRefusingSymlinks).pipe(
        Layer.provideMerge(
          GitVcsDriver.layer.pipe(
            Layer.provideMerge(
              ServerConfig.layerTest(process.cwd(), { prefix: "t3-task-folders-" }),
            ),
            Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
          ),
        ),
      ),
    ),
    Effect.scoped,
  );
};

/** A plain folder of repositories beside the agents' own folders and guidance. */
const multiRepositoryFolder = Effect.gen(function* () {
  const { removeWorktree } = yield* GitVcsDriver.GitVcsDriver;
  const { fileSystem, path, tmp, run, repository } = yield* fixture;
  const shop = path.join(tmp, "shop");
  const api = yield* repository("shop/api");
  const web = yield* repository("shop/web");
  yield* fileSystem.makeDirectory(path.join(shop, ".claude"));
  yield* fileSystem.makeDirectory(path.join(shop, ".scient", "skills"), { recursive: true });
  yield* fileSystem.writeFileString(path.join(shop, ".scient", "skills", "keep.md"), "keep\n");
  yield* fileSystem.writeFileString(path.join(shop, "AGENTS.md"), "guidance\n");
  const originalsIntact = Effect.gen(function* () {
    assert.isTrue(yield* fileSystem.exists(path.join(shop, ".claude")));
    assert.equal(
      yield* fileSystem.readFileString(path.join(shop, ".scient", "skills", "keep.md")),
      "keep\n",
    );
    assert.equal(yield* fileSystem.readFileString(path.join(shop, "AGENTS.md")), "guidance\n");
    assert.equal(yield* fileSystem.readFileString(path.join(api, "README.md")), "shop/api\n");
  });
  // A storage sweep's own checkout removal; outside the app, the default one cannot read Windows
  // file identities, and the links beside the checkouts are what these tests remove.
  const removeCheckout = (checkout: {
    readonly repositoryPath: string;
    readonly worktreePath: string;
  }) =>
    // The driver first stops the index refresh it started for the new checkout. Git alone can fail on
    // the files that refresh is still writing.
    removeWorktree({
      cwd: checkout.repositoryPath,
      path: checkout.worktreePath,
      force: true,
    }).pipe(Effect.as(null), Effect.orDie);
  return { fileSystem, path, shop, api, web, originalsIntact, removeCheckout };
});

it.live("links a plain project folder into a worktree when Windows refuses symbolic links", () =>
  withSymlinksRefused((state) =>
    Effect.gen(function* () {
      const { fileSystem, path, shop, api, web, originalsIntact, removeCheckout } =
        yield* multiRepositoryFolder;
      state.workspaceRoot = shop;
      state.trackedFolders = tracked(api, web);
      const { taskFolder } = yield* create("feature");
      const projectPath = taskFolder.projectPath;

      // The folders lead to the originals, and the guidance is the same file.
      for (const name of [".claude", ".scient"])
        assert.equal(
          yield* fileSystem.realPath(path.join(projectPath, name)),
          path.join(shop, name),
        );
      assert.isTrue(
        yield* isHardLinkTo(path.join(projectPath, "AGENTS.md"), path.join(shop, "AGENTS.md")),
      );
      assert.equal(taskFolder.repositories.length, 2);
      assert.isTrue(yield* fileSystem.exists(path.join(projectPath, "api", ".git")));

      // What the child writes through a link is the project's, as with a symbolic link.
      yield* fileSystem.writeFileString(path.join(projectPath, ".scient", "note.md"), "child\n");
      assert.equal(
        yield* fileSystem.readFileString(path.join(shop, ".scient", "note.md")),
        "child\n",
      );

      // Removal unlinks; it never reaches through a link into the project.
      const taskFolders = yield* TaskFolders.TaskFolders;
      const { kept } = yield* taskFolders.remove({
        root: taskFolder.root,
        force: false,
        forget: true,
        projectCommands: "permitted",
        removeCheckout,
      });
      assert.deepEqual(kept, []);
      assert.isFalse(yield* fileSystem.exists(taskFolder.root));
      yield* originalsIntact;
      assert.equal(
        yield* fileSystem.readFileString(path.join(shop, ".scient", "note.md")),
        "child\n",
      );
    }),
  ),
);

it.live(
  "keeps a thread's own files beside Windows links, and a forced removal spares the project",
  () =>
    withSymlinksRefused((state) =>
      Effect.gen(function* () {
        const { fileSystem, path, shop, api, originalsIntact, removeCheckout } =
          yield* multiRepositoryFolder;
        state.workspaceRoot = shop;
        state.trackedFolders = tracked(api);
        const { taskFolder } = yield* create("feature");
        const projectPath = taskFolder.projectPath;
        const taskFolders = yield* TaskFolders.TaskFolders;
        // Replaced rather than written in place, the guidance became the thread's own file.
        yield* fileSystem.writeFileString(path.join(projectPath, "AGENTS.tmp"), "thread\n");
        yield* fileSystem.rename(
          path.join(projectPath, "AGENTS.tmp"),
          path.join(projectPath, "AGENTS.md"),
        );

        const { kept } = yield* taskFolders.remove({
          root: taskFolder.root,
          force: false,
          forget: false,
          projectCommands: "permitted",
          removeCheckout,
        });
        assert.deepEqual(
          kept.map((entry) => entry.reason),
          ["has files that exist only in this folder"],
        );
        assert.equal(
          yield* fileSystem.readFileString(path.join(projectPath, "AGENTS.md")),
          "thread\n",
        );

        yield* taskFolders.remove({
          root: taskFolder.root,
          force: true,
          forget: true,
          projectCommands: "permitted",
          removeCheckout,
        });
        assert.isFalse(yield* fileSystem.exists(taskFolder.root));
        yield* originalsIntact;
      }),
    ),
);
