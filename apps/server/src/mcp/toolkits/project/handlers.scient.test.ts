import { initializeScientProject } from "@scientfactory/project-init";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect } from "@effect/vitest";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../../../config.ts";
import * as GitWorkflow from "../../../git/GitWorkflowService.ts";
import * as ThreadLaunch from "../../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../../../persistence/Sqlite.ts";
import * as ManagedProjectFolders from "../../../project/ManagedProjectFolders.ts";
import * as ProjectCloneTracker from "../../../project/ProjectCloneTracker.ts";
import * as Project from "../../../project/ProjectService.ts";
import * as DocumentText from "../../../provider/DocumentText.ts";
import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as ProjectHandlers from "./handlers.ts";
import { ProjectToolkit } from "./tools.ts";
import { assert, it } from "@effect/vitest";
import { GitCommandError } from "@t3tools/contracts/git";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as PlatformError from "effect/PlatformError";
import * as Layer from "effect/Layer";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as GitVcsDriver from "../../../vcs/GitVcsDriver.ts";
import { defaultWorktreeStrategy } from "./handlers.ts";

const result = (exitCode: number, stdout = "", stderr = "") => ({
  exitCode: ChildProcessSpawner.ExitCode(exitCode),
  stdout,
  stderr,
  stdoutTruncated: false,
  stderrTruncated: false,
});

const timedOut = (operation: string, cwd: string) =>
  new GitCommandError({ operation, command: "git", cwd, detail: "Git command timed out." });

const REFUSED = "fatal: detected dubious ownership in repository at '/repo'";
const NOT_A_REPOSITORY = "fatal: not a git repository (or any of the parent directories): .git";
const MISSING_GITDIR = "fatal: not a git repository: /main/.git/worktrees/repo";

const gitAnswering = (
  headProbe:
    | "timeout"
    | "unborn"
    | "missing-object"
    | "commit"
    | "refused"
    | "missing-gitdir"
    | "not-a-repository",
) =>
  Layer.merge(
    // A worktree whose gitdir is gone still has its `.git` file; a plain folder has none.
    FileSystem.layerNoop({
      lstat: (path) =>
        headProbe === "missing-gitdir" && path === "/repo/.git"
          ? Effect.succeed({ type: "File" } as FileSystem.File.Info)
          : Effect.fail(
              PlatformError.systemError({
                _tag: "NotFound",
                module: "FileSystem",
                method: "lstat",
                pathOrDescriptor: path,
              }),
            ),
    }),
    gitDriverAnswering(headProbe),
  );

const gitDriverAnswering = (headProbe: Parameters<typeof gitAnswering>[0]) =>
  Layer.mock(GitVcsDriver.GitVcsDriver)({
    resolveCommit: (input) =>
      headProbe === "commit"
        ? Effect.succeed({ commitSha: "abc123" })
        : Effect.fail(
            headProbe === "timeout"
              ? timedOut("GitVcsDriver.resolveCommit", input.cwd)
              : new GitCommandError({
                  operation: "GitVcsDriver.resolveCommit",
                  command: "git",
                  cwd: input.cwd,
                  detail: "Needed a single revision",
                }),
          ),
    execute: (input) =>
      input.args[0] === "rev-parse"
        ? headProbe === "timeout"
          ? Effect.fail(timedOut(input.operation, input.cwd))
          : Effect.succeed(
              headProbe === "refused"
                ? result(128, "", REFUSED)
                : headProbe === "missing-gitdir"
                  ? result(128, "", MISSING_GITDIR)
                  : headProbe === "not-a-repository"
                    ? result(128, "", NOT_A_REPOSITORY)
                    : // A missing commit object fails only the commit check; HEAD still names it.
                      headProbe === "missing-object"
                      ? result(input.args.at(-1) === "HEAD" ? 0 : 1, "abc123\n")
                      : result(headProbe === "unborn" ? 1 : 0, "abc123\n"),
            )
        : Effect.succeed(result(0, "main\n")),
  });

it.effect("a HEAD probe that never answers refuses the worktree default instead of sharing", () =>
  Effect.gen(function* () {
    const failure = yield* defaultWorktreeStrategy("/repo").pipe(
      Effect.provide(gitAnswering("timeout")),
      Effect.flip,
    );
    assert.equal(failure.code, "orchestration_error");
    assert.include(failure.message, "pass workspaceStrategy");
    // A checkout Git refuses exits 128 like a non-repository, but is no proof of either.
    const refused = yield* defaultWorktreeStrategy("/repo").pipe(
      Effect.provide(gitAnswering("refused")),
      Effect.flip,
    );
    assert.equal(refused.code, "orchestration_error");
    // So does a worktree whose gitdir is gone: Git calls it no repository, but its `.git` remains.
    const missing = yield* defaultWorktreeStrategy("/repo").pipe(
      Effect.provide(gitAnswering("missing-gitdir")),
      Effect.flip,
    );
    assert.equal(missing.code, "orchestration_error");
    assert.include(missing.message, "pass workspaceStrategy");

    // Git's own answer still decides: no commit or no repository stays shared, a branch gets a worktree.
    assert.isUndefined(
      yield* defaultWorktreeStrategy("/repo").pipe(Effect.provide(gitAnswering("unborn"))),
    );
    assert.isUndefined(
      yield* defaultWorktreeStrategy("/repo").pipe(
        Effect.provide(gitAnswering("not-a-repository")),
      ),
    );
    // HEAD is not peeled, so a branch whose tip object is missing still gets its worktree.
    assert.deepEqual(
      yield* defaultWorktreeStrategy("/repo").pipe(Effect.provide(gitAnswering("missing-object"))),
      { type: "worktree", baseRef: "main" },
    );
    assert.deepEqual(
      yield* defaultWorktreeStrategy("/repo").pipe(Effect.provide(gitAnswering("commit"))),
      { type: "worktree", baseRef: "main" },
    );
  }),
);

// regression: da6192a0125 unify managed scratch admission and allocation
it.effect(
  "honors the Scient gate and initializes agent-created projects through the real service",
  () =>
    Effect.gen(function* () {
      const sourceThreadId = ThreadId.make("source-thread");
      const createdProjectId = ProjectId.make("project:named");
      const providerInstanceId = ProviderInstanceId.make("codex");
      const caller = {
        id: sourceThreadId,
        projectId: ProjectId.make("project:caller"),
        providerInstanceId,
        modelSelection: { instanceId: providerInstanceId, model: "gpt-5" },
        runtimeMode: "full-access",
        interactionMode: "default",
        activeRunId: "active-run",
        archivedAt: null,
        deletedAt: null,
      } as OrchestrationV2ThreadShell;
      const registered: Array<string> = [];
      const createdProject = {
        id: createdProjectId,
        title: "Pinball Stats",
        workspaceRoot: "/projects/pinball-stats",
        defaultModelSelection: null,
        scripts: [],
        createdAt: "2026-10-01T00:00:00.000Z",
        updatedAt: "2026-10-01T00:00:00.000Z",
        deletedAt: null,
      };
      const stored = new Map<ProjectId, typeof createdProject>();
      const dependencies = Layer.mergeAll(
        ServerSettings.layerTest(),
        Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
        NodeCrypto.layer,
        Layer.mock(ProjectCloneTracker.ProjectCloneTracker)({ get: () => Effect.succeed(null) }),
        Layer.succeed(McpInvocationContext.McpInvocationContext, {
          environmentId: EnvironmentId.make("environment"),
          requestNamespace: "session",
          thread: {
            threadId: sourceThreadId,
            providerSessionId: "session",
            providerInstanceId,
          },
          client: undefined,
          issuedAt: 0,
          capabilities: new Set(["orchestration" as const]),
        }),
        Layer.mock(ThreadManagement.ThreadManagementService)({
          getThreadShell: () => Effect.succeed(caller),
        }),
        Layer.mock(ThreadLaunch.ThreadLaunchService)({}),
        Layer.mock(Project.ProjectService)({
          create: (input) =>
            Effect.sync(() => {
              registered.push(input.workspaceRoot);
              const saved = {
                ...createdProject,
                id: input.projectId,
                title: input.title,
                workspaceRoot: input.workspaceRoot,
              };
              stored.set(input.projectId, saved);
              return saved;
            }),
          getById: (projectId) => Effect.succeed(Option.fromNullishOr(stored.get(projectId))),
        }),
        Layer.mock(GitWorkflow.GitWorkflowService)({ repositoryRoot: () => Effect.succeed(null) }),
        Layer.mock(GitVcsDriver.GitVcsDriver)({}),
        DocumentText.layer.pipe(Layer.provideMerge(NodeServices.layer)),
        ServerConfig.layerTest(process.cwd(), { prefix: "t3-named-project-" }).pipe(
          Layer.provide(NodeServices.layer),
        ),
      );
      const makeHandler = (namedProjectsEnabled: boolean) =>
        Effect.gen(function* () {
          const folders = ManagedProjectFolders.layerWithOptions({
            namedProjectsEnabled,
            scientProjects: true,
          }).pipe(Layer.provide(SqlitePersistence.layerMemory));
          const toolkit = yield* ProjectToolkit.pipe(
            Effect.provide(
              McpToolAccess.HandlersLayer.layer(ProjectHandlers.layer).pipe(
                Layer.provide(folders),
                Layer.provide(dependencies),
              ),
            ),
          );
          const inbox = (params: Parameters<typeof toolkit.handle<"scient_project_inbox">>[1]) =>
            toolkit
              .handle("scient_project_inbox", params)
              .pipe(
                Stream.unwrap,
                Stream.runCollect,
                Effect.provide(folders.pipe(Layer.provideMerge(dependencies))),
              );
          const create = (params: Parameters<typeof toolkit.handle<"scient_project_create">>[1]) =>
            toolkit
              .handle("scient_project_create", params)
              .pipe(
                Stream.unwrap,
                Stream.runCollect,
                Effect.provide(folders.pipe(Layer.provideMerge(dependencies))),
              );
          const read = (projectId?: ProjectId) =>
            toolkit
              .handle("scient_project_read", projectId ? { projectId } : {})
              .pipe(
                Stream.unwrap,
                Stream.runCollect,
                Effect.provide(folders.pipe(Layer.provideMerge(dependencies))),
              );
          return { create, inbox, read };
        });
      const { create: handle } = yield* makeHandler(false);

      for (const extra of [{}, { scripts: [] }, { trackedFolders: [] }]) {
        const result = yield* handle({ title: "Pinball Stats", ...extra });
        expect(result.at(-1)?.result).toMatchObject({
          code: "orchestration_error",
          message: "Starting a project from just a name is not available on this environment.",
        });
      }
      expect(registered).toEqual([]);

      yield* handle({ title: "Existing", workspaceRoot: "/work/existing" });
      expect(registered).toEqual(["/work/existing"]);

      for (const extra of [
        {
          scripts: [
            {
              id: "setup",
              name: "Setup",
              command: "true",
              icon: "configure" as const,
              runOnWorktreeCreate: false,
            },
          ],
        },
        { defaultModelSelection: { instanceId: providerInstanceId, model: "gpt-5" } },
      ]) {
        const rejected = yield* handle({ title: "Configured", ...extra });
        expect(rejected.at(-1)?.result).toMatchObject({ code: "invalid_request" });
      }
      const { create, inbox, read } = yield* makeHandler(true);
      const fs = yield* FileSystem.FileSystem.pipe(Effect.provide(NodeServices.layer));
      const parentDirectory = yield* fs.makeTempDirectoryScoped({ prefix: "scient-mcp-create-" });
      const result = yield* create({
        title: "Pinball Stats",
        parentDirectory,
        startingPoint: "research",
      });
      const workspaceRoot = yield* fs.realPath(`${parentDirectory}/Pinball Stats`);
      expect(result.at(-1)?.result).toMatchObject({ title: "Pinball Stats", workspaceRoot });
      expect(yield* fs.readFileString(`${workspaceRoot}/PROJECT.md`)).toContain("Research");
      const projectId = [...stored.values()].find((p) => p.workspaceRoot === workspaceRoot)!.id;
      const folder = "Inbox - Pinball Stats";
      expect((yield* read(projectId)).at(-1)?.encodedResult).toMatchObject({
        inbox: { path: folder, count: 0, root: workspaceRoot },
      });
      const originalCaller = { ...caller };
      Object.assign(caller, {
        projectId,
        interactionMode: "plan",
        runtimeMode: "approval-required",
      });
      expect((yield* read()).at(-1)?.encodedResult).toMatchObject({ inbox: { path: folder } });
      expect((yield* inbox({ action: "remove", folder })).at(-1)?.result).toMatchObject({
        code: "capability_denied",
      });
      const worktreePath = yield* fs.makeTempDirectoryScoped({ prefix: "scient-inbox-worktree-" });
      yield* Effect.promise(() =>
        initializeScientProject({ root: worktreePath, title: "Checkout" }),
      );
      Object.assign(caller, { ...originalCaller, projectId, worktreePath });
      expect((yield* read()).at(-1)?.encodedResult).toMatchObject({
        inbox: { path: "Inbox - Checkout", root: worktreePath },
      });
      expect(
        (yield* inbox({ action: "remove", folder: "Inbox - Checkout" })).at(-1)?.result,
      ).toMatchObject({ path: null });
      expect(yield* fs.exists(`${workspaceRoot}/${folder}/.scient-inbox`)).toBe(true);
      Object.assign(caller, originalCaller);
      expect((yield* inbox({ projectId, action: "remove", folder })).at(-1)?.result).toMatchObject({
        path: null,
      });
      yield* fs.makeDirectory(`${workspaceRoot}/Courses/Incoming`, { recursive: true });
      expect((yield* read(projectId)).at(-1)?.encodedResult).toMatchObject({
        inbox: {
          path: null,
          count: 0,
          root: workspaceRoot,
          suggestions: ["Courses/Incoming", folder],
        },
      });
      expect(
        (yield* inbox({ projectId, action: "assign", folder: "Notes" })).at(-1)?.result,
      ).toMatchObject({ path: "Notes" });
      expect(yield* fs.exists(`${workspaceRoot}/Notes/.scient-inbox`)).toBe(true);
      expect(
        (yield* inbox({ projectId: ProjectId.make("unknown"), action: "create" })).at(-1)?.result,
      ).toMatchObject({ code: "invalid_request" });
    }).pipe(Effect.scoped),
);
