// oxlint-disable effecttsgo/node-builtin-import -- a real project folder for the workspace receipt.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { initializeScientProject } from "@scientfactory/project-init";
import { expect, it } from "@effect/vitest";
import {
  AnalysisRuntimeId,
  AnalysisSourceRevision,
  type AnalysisRunSnapshot,
  type AnalysisStartRunInput,
} from "@t3tools/contracts/scientAnalysis";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import { computeWorkspaceResolverForTest } from "../../../scient/compute/ComputeWorkspaceTestUtils.ts";
import { WorkspaceBindingResolver } from "../../../scient/projectScope/WorkspaceBindingResolver.ts";
import { AgentInvocationContext } from "../../../scient/operations/AgentInvocationContext.ts";
import { ComputeMcpGateway } from "./ComputeMcpGateway.ts";
import { projectRelativePath, resolveAgentProjectPath } from "./agentProjectPath.ts";
import { runScientComputeFile } from "./handlers.ts";

const finishedRun = (input: AnalysisStartRunInput): AnalysisRunSnapshot =>
  ({
    runtime: { label: "Java", version: "21.0.11" },
    source: { relativePath: input.relativePath },
    artifacts: [{ label: "chart.png" }],
    writtenFiles: ["table.csv"],
    receipt: {
      runId: input.runId,
      status: "failed",
      startedAt: "2026-11-01T00:00:00.000Z",
      finishedAt: "2026-11-01T00:00:01.000Z",
      failureMessage: "Java exited with code 1.",
      output: [{ text: "a.java:1: error\n" }],
    },
  }) as unknown as AnalysisRunSnapshot;

const available = (kind: string) => ({
  id: AnalysisRuntimeId.make(`file:${kind}`),
  kind,
  availability: "available",
});

const tempProject = () =>
  NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "run-file-")));

const scoped = Effect.fn("runFile.test.scoped")(function* (
  runtimes: ReadonlyArray<ReturnType<typeof available>>,
  contents: string,
  path: string,
  project?: string,
  options: {
    /** Project files that exist; when given, any other path reads as missing. */
    readonly files?: ReadonlyArray<string>;
    readonly inputs?: ReadonlyArray<string>;
    readonly run?: string;
    readonly gateway?: Record<string, unknown>;
  } = {},
) {
  const root = project ?? tempProject();
  yield* Effect.promise(() => initializeScientProject({ root }));
  const workspace = yield* computeWorkspaceResolverForTest.resolveWorkspaceRoot(root);
  const started: AnalysisStartRunInput[] = [];
  const searched: string[] = [];
  const result = yield* runScientComputeFile({
    path,
    ...(options.inputs === undefined ? {} : { inputs: options.inputs }),
    ...(options.run === undefined ? {} : { run: options.run }),
  }).pipe(
    Effect.provideService(ComputeMcpGateway, {
      readFile: ({ relativePath }: { readonly relativePath: string }) =>
        Effect.succeed(
          options.files === undefined || options.files.includes(relativePath)
            ? {
                relativePath,
                contents,
                revision: AnalysisSourceRevision.make("revision"),
              }
            : { relativePath, contents: "", exists: false, revision: "missing" },
        ),
      searchEntries: ({ query }: { readonly query: string }) => {
        searched.push(query);
        return Effect.succeed({
          entries: (options.files ?? []).map((file) => ({ path: file, kind: "file" })),
          truncated: false,
        });
      },
      inspectFileRuntimes: () => Effect.succeed({ runtimes }),
      subscribeFileRuns: () => Effect.succeed(Stream.empty),
      startFileRun: (input: AnalysisStartRunInput) => {
        started.push(input);
        return Effect.succeed(finishedRun(input));
      },
      ...options.gateway,
    } as never),
    Effect.provideService(WorkspaceBindingResolver, computeWorkspaceResolverForTest),
    Effect.provideService(AgentInvocationContext, {
      environmentId: workspace.binding.environmentId,
      threadId: ThreadId.make("thread-run-file"),
      providerSessionId: "provider-session-run-file",
      providerInstanceId: ProviderInstanceId.make("claudeAgent"),
      capabilities: new Set(["compute"] as const),
      issuedAt: 1,
      workspace,
    }),
    Effect.result,
  );
  return { result, started, searched, root };
});

const failure = (result: { readonly _tag: string }) =>
  result._tag === "Failure"
    ? (result as unknown as { failure: { message: string } }).failure
    : null;

it.effect("runs a file through the same run the app starts, and reports what it made", () =>
  Effect.gen(function* () {
    const { result, started } = yield* scoped([available("java")], "class A {}", "a.java");
    expect(started[0]?.runtimeId).toBe("file:java");
    expect(started[0]?.sourceRevision).toBe("revision");
    expect(started[0]).toHaveProperty("agentThreadId", "thread-run-file");
    expect(result._tag === "Success" && result.success).toMatchObject({
      runtime: "Java 21.0.11",
      run: { status: "failed", figures: 1 },
      wrote: [],
      changed: ["table.csv", "chart.png"],
    });
    expect(result._tag === "Success" && result.success.run.output).toContain("exited with code 1");
    expect(result._tag === "Success" && result.success.run.output).toContain("a.java:1: error");
  }),
);

it.effect("accepts the full path of a file in the project", () =>
  Effect.gen(function* () {
    const project = NodeFS.realpathSync(
      NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "run-file-")),
    );
    const { started } = yield* scoped(
      [available("java")],
      "class A {}",
      NodePath.join(project, "src", "a.java"),
      project,
    );
    expect(started[0]?.relativePath).toBe("src/a.java");
  }),
);

it("shortens only a plain path under the project", () => {
  expect(projectRelativePath("/lab", "/lab/src/a.c", "/")).toBe("src/a.c");
  expect(projectRelativePath("/lab", "src/a.c", "/")).toBe("src/a.c");
  expect(projectRelativePath("C:\\lab", "C:\\lab\\src\\a.c", "\\")).toBe("src/a.c");
  // Folding these could pass through a symlink, or leave the project.
  expect(projectRelativePath("/lab", "/lab/nested/../a.c", "/")).toBe("/lab/nested/../a.c");
  expect(projectRelativePath("/lab", "/lab2/a.c", "/")).toBe("/lab2/a.c");
  expect(projectRelativePath("/lab", "/etc/passwd", "/")).toBe("/etc/passwd");
  // On POSIX a backslash is part of a file's name.
  expect(projectRelativePath("/lab", "/lab/a\\b.c", "/")).toBe("a\\b.c");
});

it.effect("sends a shared file type to the language that is installed", () =>
  Effect.gen(function* () {
    const { started } = yield* scoped([available("gp")], "1 + 1\n", "a.gp");
    expect(started[0]?.runtimeId).toBe("file:gp");
    const matlabSource = yield* scoped([available("octave")], "disp(42);", "a.m");
    expect(matlabSource.started[0]?.runtimeId).toBe("file:octave");
  }),
);

it.effect("names the file an agent meant when it gave a path from a subfolder", () =>
  Effect.gen(function* () {
    // Before: "Cannot read 'a.java'." with no hint of where paths start.
    const { result, started, root } = yield* scoped(
      [available("java")],
      "class A {}",
      "a.java",
      undefined,
      { files: ["analysis/a.java", "analysis/other/b.java"] },
    );
    expect(started).toEqual([]);
    const message = failure(result)?.message ?? "";
    expect(message).toContain(`There is no file 'a.java' in this chat's workspace (${root})`);
    expect(message).toContain("not to a shell's working directory");
    expect(message).toContain("Did you mean path 'analysis/a.java'?");
  }),
);

it.effect(
  "runs a project file named by an absolute path another way than the root is spelled",
  () =>
    Effect.gen(function* () {
      // Before: "Choose a file inside this project." for any spelling but the exact root prefix.
      const project = tempProject();
      NodeFS.mkdirSync(NodePath.join(project, "src"));
      NodeFS.writeFileSync(NodePath.join(project, "src", "a.java"), "class A {}");
      // Another name for the same folder, as macOS gives /var for /private/var.
      const alias = `${project}-alias`;
      NodeFS.symlinkSync(project, alias, "junction");
      const throughAlias = yield* scoped(
        [available("java")],
        "class A {}",
        NodePath.join(alias, "src", "a.java"),
        project,
      );
      expect(throughAlias.started[0]?.relativePath).toBe("src/a.java");
      const sep = NodePath.sep;
      const throughParent = yield* scoped(
        [available("java")],
        "class A {}",
        `${project}${sep}src${sep}..${sep}src${sep}a.java`,
        project,
      );
      expect(throughParent.started[0]?.relativePath).toBe("src/a.java");
    }),
);

it.effect("records declared inputs given by absolute path relative to the project", () =>
  Effect.gen(function* () {
    const project = tempProject();
    NodeFS.mkdirSync(NodePath.join(project, "data"));
    NodeFS.writeFileSync(NodePath.join(project, "data", "x.csv"), "a\n1\n");
    const { started } = yield* scoped([available("java")], "class A {}", "a.java", project, {
      inputs: [NodePath.join(project, "data", "x.csv"), "data/y.csv"],
    });
    // The analysis start input carries the setup beyond the contract's fields.
    expect((started[0] as { readonly inputs?: unknown } | undefined)?.inputs).toEqual([
      "data/x.csv",
      "data/y.csv",
    ]);
  }),
);

it.effect("refuses a declared input outside the workspace and says where the workspace is", () =>
  Effect.gen(function* () {
    const outside = NodePath.join(tempProject(), "x.csv");
    const { result, started, root } = yield* scoped(
      [available("java")],
      "class A {}",
      "a.java",
      undefined,
      { inputs: [outside] },
    );
    expect(started).toEqual([]);
    expect(failure(result)?.message).toBe(
      `Declared input '${outside}' is outside this chat's workspace (${root}). Name a file inside it, relative to that folder.`,
    );
  }),
);

it.effect("says a run id it cannot find is unknown, rather than a generic failure", () =>
  Effect.gen(function* () {
    const { result } = yield* scoped([available("java")], "class A {}", "a.java", undefined, {
      run: "4c1f0f3e-0000-4000-8000-000000000000",
      gateway: {
        getFileRun: () =>
          Effect.fail({ _tag: "AnalysisOperationError", reason: "run-not-found", message: "gone" }),
        findRun: () => Effect.succeed(null),
      },
    });
    expect(failure(result)?.message).toContain(
      "There is no run '4c1f0f3e-0000-4000-8000-000000000000' in this chat's workspace",
    );
  }),
);

it("reads Git Bash drive paths and never contacts a host outside the workspace's own share", async () => {
  const resolved: string[] = [];
  const windows = {
    path: NodePath.win32,
    realpath: (path: string) => {
      resolved.push(path);
      return Promise.resolve(NodePath.win32.normalize(path));
    },
  };
  const inside = { _tag: "inside", relativePath: "sub/a.py" };
  expect(await resolveAgentProjectPath("C:\\proj", "/c/proj/sub/a.py", windows)).toEqual(inside);
  resolved.length = 0;
  // Resolving one of these would send the user's Windows sign-in to that host.
  for (const path of ["\\\\host\\share\\a.py", "//host/share/a.py", "\\\\.\\pipe\\x"]) {
    expect(await resolveAgentProjectPath("C:\\proj", path, windows)).toEqual({
      _tag: "outside",
      absolutePath: path,
    });
    expect(await resolveAgentProjectPath("\\\\lab\\data\\proj", path, windows)).toMatchObject({
      _tag: "outside",
    });
  }
  expect(resolved).toEqual([]);
  expect(
    await resolveAgentProjectPath("\\\\lab\\data\\proj", "//LAB/Data/proj/sub/a.py", windows),
  ).toEqual(inside);
});

it("resolves absolute paths through the host, and keeps relative ones as given", async () => {
  const project = tempProject();
  NodeFS.mkdirSync(NodePath.join(project, "sub"));
  NodeFS.writeFileSync(NodePath.join(project, "sub", "a.py"), "");
  expect(await resolveAgentProjectPath(project, "sub/a.py")).toEqual({
    _tag: "inside",
    relativePath: "sub/a.py",
  });
  expect(await resolveAgentProjectPath(project, NodePath.join(project, "sub", "new.py"))).toEqual({
    _tag: "inside",
    relativePath: "sub/new.py",
  });
  const sep = NodePath.sep;
  expect(
    await resolveAgentProjectPath(project, `${project}${sep}sub${sep}..${sep}..${sep}a.py`),
  ).toMatchObject({ _tag: "outside" });
  expect(await resolveAgentProjectPath(project, project)).toMatchObject({ _tag: "outside" });
  if (NodePath.sep === "\\") {
    // Windows paths compare without regard to letter case.
    expect(
      await resolveAgentProjectPath(project, NodePath.join(project.toUpperCase(), "sub", "a.py")),
    ).toEqual({ _tag: "inside", relativePath: "sub/a.py" });
  }
});
